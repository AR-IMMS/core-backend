import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import * as restate from '@restatedev/restate-sdk';
import type { EnrollmentCompletedEvent } from '../../../src/modules/agent-management/application/enrollment/enrollment-completed.event';
import { FleetOperationPendingError } from '../../../src/modules/agent-management/application/enrollment/errors/fleet-operation-pending.error';
import { synchronizeEnrollmentEvent } from '../../../src/modules/agent-management/presentation/restate/enrollment-event.handler';
import type { AgentNodeLifecycleCoordination } from '../../../src/modules/agent-management/contracts';
import type {
  AssetId,
  AssetTopologyCommandActor,
  RequestAssetMaintenanceStateChange,
} from '../../../src/modules/asset-topology/contracts';
import { DomainError } from '../../../src/modules/asset-topology/domain/shared/domain-error';
import { NodeLifecyclePendingError } from '../../../src/modules/asset-topology/application/lifecycle/node-lifecycle-orchestrator';
import { unlinkOperationId } from '../../../src/modules/agent-management/application/unlink/unlink-operation-id';
import { preflight, runSuite, scenario } from './support/runner';
import {
  createPlacedNode,
  invite,
  enroll,
  assertExchangeRejected,
  type Enrollment,
} from './support/enrollment.fixture';
import { withFleetDatabase } from './support/durability.assertions';
import {
  assertPair,
  assertInvitation,
  type FleetDB,
} from './support/technical.assertions';
import { acquire, complete } from './support/technical.lifecycle';
import {
  docker,
  isolatedContainer,
  running,
  until,
} from './support/docker.driver';
import { restartStopped } from './support/fault.driver';
import {
  createBoundary,
  injectSyncFailure,
  INJECTED_FAILURE,
  type Boundary,
} from './support/enrollment-durability-boundary';
import {
  CORE_DB,
  client,
  bound,
  waitCore,
  bindingAudit,
  record,
  type CoreDB,
} from './support/enrollment-durability-public';
import { CORE_API } from './support/invocation.client';

async function eventFor(
  fleet: FleetDB,
  e: Enrollment,
): Promise<EnrollmentCompletedEvent> {
  const id = `enrollment:${e.invitationId}`;
  const row = await fleet
    .collection<{ _id: string; event: unknown }>('identity_enrollment_outbox')
    .findOne({ _id: id });
  assert(row);
  const event = record(row.event);
  const data = record(event.data);
  assert.equal(event.event_id, id);
  assert.equal(event.event_type, 'fleet.enrollment.completed');
  assert.equal(event.schema_version, 2);
  assert(
    event.occurred_at instanceof Date && typeof data.operation_id === 'string',
  );
  assert.equal(data.invitation_id, e.invitationId);
  assert.equal(data.installation_id, e.agentId);
  assert.equal(data.node_id, e.nodeId);
  assert.equal(data.fleet_binding_id, e.enrollmentId);
  return {
    event_id: id,
    event_type: 'fleet.enrollment.completed',
    schema_version: 2,
    occurred_at: event.occurred_at.toISOString(),
    data: {
      operation_id: data.operation_id,
      invitation_id: e.invitationId,
      installation_id: e.agentId,
      node_id: e.nodeId,
      fleet_binding_id: e.enrollmentId,
    },
  };
}

function request(
  node: string,
  targetState: 'ACTIVE' | 'MAINTENANCE',
): RequestAssetMaintenanceStateChange {
  return { assetId: node as AssetId, targetState, source: { type: 'manual' } };
}
function actorFromToken(token: string): AssetTopologyCommandActor {
  const claims = record(
    JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as unknown,
  );
  assert(typeof claims.sub === 'string' && claims.sub.length > 0);
  return {
    type: 'user',
    id: claims.sub,
    context: { request_id: randomUUID() },
  };
}

async function gate(
  fleet: FleetDB,
  node: string,
  status: 'OPEN' | 'CLOSED',
  owner?: string,
) {
  const row = await fleet
    .collection<{
      _id: string;
      status: string;
      pending_operation_id?: string;
      version: number;
    }>('identity_enrollment_gates')
    .findOne({ _id: node });
  assert(row);
  assert.equal(row.status, status);
  assert.equal(row.pending_operation_id, owner);
  return row;
}

function maintenanceAudit(core: CoreDB, node: string) {
  return core.collection('platform_event_outbox').countDocuments({
    'fact.resource.id': node,
    'fact.payload.action':
      'asset_topology.asset.maintenance_state_changed.manual',
  });
}

/** Verify real Mongo transactions, with only the return boundary fault injected. */
async function transactionRecovery(
  core: CoreDB,
  b: Boundary,
  e: Enrollment,
  event: EnrollmentCompletedEvent,
): Promise<void> {
  const bindingId = `fleet:${e.invitationId}`;
  const projections = core.collection('agent_management_fleet_bindings');
  for (const mode of ['rollback', 'lost-commit'] as const) {
    const fault = injectSyncFailure(b, mode);
    await assert.rejects(
      () => synchronizeEnrollmentEvent(fault.sync, event),
      (error: unknown) =>
        error instanceof FleetOperationPendingError &&
        error.stage === 'CORE_BINDING_SYNC',
    );
    assert(fault.reached(), 'Expected exact transaction failure point');
    const count = mode === 'rollback' ? 0 : 1;
    assert.equal(await projections.countDocuments({ bindingId }), count);
    assert.equal(await bindingAudit(core, bindingId, 1), count);
    assert.equal(
      (await b.operations.findByInvitationId(e.invitationId))?.status,
      mode === 'rollback' ? 'SYNC_PENDING' : 'BOUND',
    );
  }
  const sync = b.synchronization();
  const badEvent = {
    ...event,
    data: { ...event.data, fleet_binding_id: randomUUID() },
  };
  await assert.rejects(
    () => synchronizeEnrollmentEvent(sync, badEvent),
    (error: unknown) =>
      error instanceof restate.TerminalError &&
      error.message === 'FLEET_EVENT_IDENTITY_MISMATCH',
  );
  assert.deepEqual(await synchronizeEnrollmentEvent(sync, event), {
    outcome: 'BOUND',
  });
  assert.equal(
    await projections.countDocuments({
      bindingId,
      status: 'active',
      fleetBindingId: e.enrollmentId,
    }),
    1,
  );
  assert.equal(await bindingAudit(core, bindingId, 1), 1);
}

/** Own a real competing gate, then verify a lost completion acknowledgement. */
async function maintenanceRecovery(
  core: CoreDB,
  fleet: FleetDB,
  b: Boundary,
  e: Enrollment,
  event: EnrollmentCompletedEvent,
  actor: AssetTopologyCommandActor,
): Promise<void> {
  const node = e.nodeId;
  const command = request(node, 'MAINTENANCE');
  const competing = await acquire(e);
  let pendingId: string | undefined;
  await assert.rejects(
    () => b.maintenance().requestMaintenanceStateChange(command, actor),
    (error: unknown) => {
      if (!(error instanceof NodeLifecyclePendingError)) return false;
      pendingId = error.operationId;
      return error.stage === 'GATE_CLOSE_PENDING';
    },
  );
  assert(pendingId);
  await gate(fleet, node, 'CLOSED', competing.operation_id);
  assert.equal((await b.assets.findById(node))?.lifecycleState, 'ACTIVE');
  // Only release the fixture-owned gate whose business mutation never started.
  await complete(competing);
  let lost = false;
  const coordination: AgentNodeLifecycleCoordination = {
    async closeEnrollmentGate(input) {
      const acquired = await b.coordination.closeEnrollmentGate(input);
      const before = await gate(fleet, node, 'CLOSED', acquired.operationId);
      // Replaying an old exact completion may succeed idempotently but must not
      // reopen the newly owned gate or change its version.
      await complete(competing);
      assert.deepEqual(
        await gate(fleet, node, 'CLOSED', acquired.operationId),
        before,
      );
      return acquired;
    },
    async completeEnrollmentGate(input) {
      await b.coordination.completeEnrollmentGate(input);
      lost = true;
      throw INJECTED_FAILURE;
    },
  };
  const operationId = pendingId;
  assert.ok(operationId, 'Expected a pending maintenance operation ID');
  await assert.rejects(
    () => b.maintenance(coordination).resume(operationId, actor),
    (error: unknown) =>
      error instanceof NodeLifecyclePendingError &&
      error.operationId === pendingId &&
      error.stage === 'COMMIT_PENDING_GATE_FINALIZE',
  );
  assert(lost, 'Expected lost gate completion result');
  await gate(fleet, node, 'CLOSED');
  assert.equal((await b.assets.findById(node))?.lifecycleState, 'MAINTENANCE');
  assert.equal(await maintenanceAudit(core, node), 1);
  await b.maintenance().resume(pendingId, actor);
  assert.equal(
    (await b.lifecycleOperations.findById(pendingId))?.stage,
    'COMPLETE',
  );
  await assertPair(fleet, e, 'ACTIVE');
  assert.deepEqual(
    await synchronizeEnrollmentEvent(b.synchronization(), event),
    { outcome: 'BOUND' },
  );
  assert.equal(await bindingAudit(core, `fleet:${e.invitationId}`, 1), 1);
  assert.equal(await maintenanceAudit(core, node), 1);
}

/** Keep Core's event consumer stopped while invoking the exact application boundary. */
async function isolatedBoundary(
  core: CoreDB,
  fleet: FleetDB,
  b: Boundary,
  token: string,
  actor: AssetTopologyCommandActor,
): Promise<void> {
  const api = client(token);
  const node = await createPlacedNode(token);
  const invitation = await invite(token, node);
  const pending = await invite(token, node);
  let e: Enrollment | undefined;
  try {
    docker(['stop', '--time', '2', isolatedContainer('core-backend')], 30_000);
    assert(!running('core-backend'));
    e = await enroll(node, invitation);
    const enrollment = e;
    const event = await eventFor(fleet, enrollment);
    await scenario(
      'TA8 enrollment won: unsynchronized generation safely aborts maintenance',
      async () => {
        await assert.rejects(
          () =>
            b
              .maintenance()
              .requestMaintenanceStateChange(
                request(node, 'MAINTENANCE'),
                actor,
              ),
          (error: unknown) =>
            error instanceof DomainError &&
            error.code === 'MAINTENANCE_BINDING_SYNC_REQUIRED',
        );
        await gate(fleet, node, 'OPEN');
        assert.equal((await b.assets.findById(node))?.lifecycleState, 'ACTIVE');
        assert.equal(await maintenanceAudit(core, node), 0);
        assert.equal(
          await core
            .collection('asset_topology_node_lifecycle_operations')
            .countDocuments({
              nodeId: node,
              outcome: 'ABORT',
              stage: 'COMPLETE',
            }),
          1,
        );
        await assertPair(fleet, enrollment, 'ACTIVE');
      },
    );
    await scenario(
      'TA6 Core rollback and lost commit with real Mongo stores; terminal identity mismatch',
      () => transactionRecovery(core, b, enrollment, event),
    );
    await scenario(
      'TA8 competing fence, stale replay, lost maintenance completion and BOUND replay',
      () => maintenanceRecovery(core, fleet, b, enrollment, event, actor),
    );
  } finally {
    await restartStopped(['core-backend']);
    await waitCore();
  }
  assert(e);
  const enrollment = e;
  const bindingId = `fleet:${invitation.id}`;
  await scenario(
    'TA8 public unlink in MAINTENANCE keeps enrollment CLOSED',
    async () => {
      const operationId = unlinkOperationId(bindingId);
      assert.equal(
        (await api(`asset-associations/${bindingId}/unlink`, 202, 'POST'))
          .operation_id,
        operationId,
      );
      await until(
        'maintenance unlink completion',
        async () =>
          (await api(`operations/${operationId}`)).status === 'COMPLETED',
        120_000,
      );
      await gate(fleet, node, 'CLOSED');
      await assertPair(fleet, enrollment, 'REVOKED');
      await assertInvitation(fleet, pending, 'CANCELLED');
      assert.equal(
        (await b.assets.findById(node))?.lifecycleState,
        'MAINTENANCE',
      );
      assert.equal(await bindingAudit(core, bindingId, 2), 1);
      await b
        .maintenance()
        .requestMaintenanceStateChange(request(node, 'ACTIVE'), actor);
      await gate(fleet, node, 'OPEN');
      assert.equal((await b.assets.findById(node))?.lifecycleState, 'ACTIVE');
      assert.equal(await maintenanceAudit(core, node), 2);
      const replacement = await enroll(
        node,
        await invite(token, node, enrollment.agentId),
        enrollment.agentId,
      );
      await bound(api, replacement.invitationId);
    },
  );
}

async function emptyNodeMaintenance(
  core: CoreDB,
  fleet: FleetDB,
  b: Boundary,
  token: string,
  actor: AssetTopologyCommandActor,
): Promise<void> {
  const node = await createPlacedNode(token);
  const invitation = await invite(token, node);
  await b
    .maintenance()
    .requestMaintenanceStateChange(request(node, 'MAINTENANCE'), actor);
  await gate(fleet, node, 'CLOSED');
  // No binding exists, so this is a gate rejection, not binding uniqueness.
  await assertExchangeRejected(invitation, 401);
  await assertInvitation(fleet, invitation, 'PENDING');
  assert.equal(
    await core
      .collection('agent_management_fleet_bindings')
      .countDocuments({ nodeId: node }),
    0,
  );
  const response = await fetch(
    `${CORE_API}/asset-topology/assets/${node}/placement`,
    {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': randomUUID(),
      },
      signal: AbortSignal.timeout(30_000),
      redirect: 'error',
    },
  );
  await response.body?.cancel();
  assert.equal(response.status, 204);
  assert.equal(await b.placements.findActiveByAsset(node), null);
  await b
    .maintenance()
    .requestMaintenanceStateChange(request(node, 'ACTIVE'), actor);
  assert.equal((await b.assets.findById(node))?.lifecycleState, 'ACTIVE');
  await gate(fleet, node, 'CLOSED');
  await assertExchangeRejected(invitation, 401);
}

async function main(): Promise<void> {
  const token = await preflight();
  assert.equal(process.env.DURABILITY_FLEET_API_ENABLED, 'true');
  assert.equal(process.env.DURABILITY_CRASH_TEST_ENABLED, 'true');
  const conn = mongoose.createConnection(
    `mongodb://127.0.0.1:37017/${CORE_DB}?directConnection=true`,
    {
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 5000,
    },
  );
  try {
    await conn.asPromise();
    const core = conn.db;
    assert(core && core.databaseName === CORE_DB);
    const b = createBoundary(conn);
    try {
      const actor = actorFromToken(token);
      await withFleetDatabase(async (fleet) => {
        await isolatedBoundary(core, fleet, b, token, actor);
        await scenario(
          'TA8 maintenance wins enrollment race; exit unmapped remains CLOSED',
          () => emptyNodeMaintenance(core, fleet, b, token, actor),
        );
      });
    } finally {
      b.close();
    }
  } finally {
    await conn.close();
  }
}
runSuite('FM11-B application boundary recovery', main);

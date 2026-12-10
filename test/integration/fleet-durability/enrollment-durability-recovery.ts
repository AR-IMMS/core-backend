import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { unlinkOperationId } from '../../../src/modules/agent-management/application/unlink/unlink-operation-id';
import { preflight, runSuite, scenario } from './support/runner';
import { createPlacedNode, invite, enroll } from './support/enrollment.fixture';
import { withFleetDatabase } from './support/durability.assertions';
import {
  assertPair,
  assertInvitation,
  nodeSnapshot,
  type FleetDB,
} from './support/technical.assertions';
import {
  arm,
  assertFaultBuild,
  assertLiveBarrier,
  assertPending,
  attach,
  disarm,
  kill,
  restartStopped,
  waitBarrier,
  type FaultKind,
  type FaultPoint,
} from './support/fault.driver';
import {
  docker,
  isolatedContainer,
  requireIsolatedPort,
  running,
  until,
  type Service,
} from './support/docker.driver';

import {
  CORE_DB as DB,
  client,
  waitCore,
  bound,
  bindingAudit,
  record,
  type CoreDB,
} from './support/enrollment-durability-public';

/** Fleet must commit independently while Core cannot consume events. */
async function coreOutage(
  core: CoreDB,
  fleet: FleetDB,
  token: string,
): Promise<void> {
  const api = client(token);
  const node = await createPlacedNode(token);
  const invitation = await invite(token, node);
  const bindingId = `fleet:${invitation.id}`;
  let enrollment: Awaited<ReturnType<typeof enroll>> | undefined;
  try {
    docker(['stop', '--time', '2', isolatedContainer('core-backend')], 30_000);
    assert(!running('core-backend'));
    enrollment = await enroll(node, invitation);
    await assertPair(fleet, enrollment, 'ACTIVE');
    assert.equal(
      await fleet
        .collection<{ _id: string }>('identity_enrollment_outbox')
        .countDocuments({
          _id: `enrollment:${invitation.id}`,
        }),
      1,
    );
    assert.equal(
      await core
        .collection('agent_management_fleet_bindings')
        .countDocuments({ bindingId }),
      0,
    );
    assert.equal(await bindingAudit(core, bindingId, 1), 0);
  } finally {
    await restartStopped(['core-backend']);
    await waitCore();
  }
  assert(enrollment);
  await bound(api, invitation.id);
  await assertPair(fleet, enrollment, 'ACTIVE');
  assert.equal(await bindingAudit(core, bindingId, 1), 1);
}

/** A lease must be recovered by the real worker after a process death. */
async function dispatcherCrash(
  core: CoreDB,
  fleet: FleetDB,
  token: string,
  point: 'after-claim' | 'before-ack',
): Promise<void> {
  const api = client(token);
  const node = await createPlacedNode(token);
  const invitation = await invite(token, node);
  const eventId = `enrollment:${invitation.id}`;
  const bindingId = `fleet:${invitation.id}`;
  const hash = createHash('sha256').update(eventId).digest('hex');
  const path = arm('outbox', hash, point);
  const outbox = fleet.collection<{
    _id: string;
    owner?: string;
    available_at: Date;
    delivered_at?: Date;
    invocation_id?: string;
  }>('identity_enrollment_outbox');
  try {
    const enrollment = await enroll(node, invitation);
    await waitBarrier(path);
    const leased = await outbox.findOne({ _id: eventId });
    assert(
      leased?.owner &&
        !leased.delivered_at &&
        leased.available_at instanceof Date,
    );
    assert(
      leased.available_at.getTime() - Date.now() > 8_000,
      'Lease too close to expiry',
    );
    await assertPair(fleet, enrollment, 'ACTIVE');
    if (point === 'after-claim') {
      assert.equal(
        await core
          .collection('agent_management_fleet_bindings')
          .countDocuments({ bindingId }),
        0,
      );
    }
    // The before-ack barrier is reached only after a valid Restate receipt.
    // Its lease is deliberately not released by the test runner.
    assertLiveBarrier(path);
    kill('fleet-manager');
    assert(!running('fleet-manager'));
    const stranded = await outbox.findOne({ _id: eventId });
    assert(
      stranded && stranded.owner === leased.owner && !stranded.delivered_at,
    );
    assert.equal(
      stranded.available_at.getTime(),
      leased.available_at.getTime(),
    );
    await restartStopped(['fleet-manager']);
    await until(
      'expired lease redelivery',
      async () => {
        const row = await outbox.findOne({ _id: eventId });
        return Boolean(
          row?.delivered_at &&
          row.invocation_id?.startsWith('inv_') &&
          !row.owner,
        );
      },
      120_000,
    );
    const delivered = await outbox.findOne({ _id: eventId });
    assert(
      delivered?.delivered_at && delivered.delivered_at >= leased.available_at,
    );
    await bound(api, invitation.id);
    assert.equal(await outbox.countDocuments({ _id: eventId }), 1);
    assert.equal(
      await core.collection('agent_management_fleet_bindings').countDocuments({
        bindingId,
        status: 'active',
        fleetBindingId: enrollment.enrollmentId,
      }),
      1,
    );
    assert.equal(await bindingAudit(core, bindingId, 1), 1);
  } finally {
    try {
      await restartStopped(['fleet-manager']);
    } finally {
      disarm(path);
    }
  }
}

/** Resolve the original workflow invocation through the isolated Admin API. */
async function originalInvocation(operationId: string): Promise<string> {
  assert(/^[0-9a-f]{64}$/.test(operationId));
  const response = await fetch('http://127.0.0.1:39070/query', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: `SELECT id FROM sys_invocation WHERE target = 'AgentUnlinkWorkflow/${operationId}/run'`,
    }),
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  });
  assert.equal(response.status, 200);
  const rows = record(await response.json()).rows;
  assert(Array.isArray(rows) && rows.length === 1);
  const id = record(rows[0]).id;
  assert(typeof id === 'string' && /^inv_[A-Za-z0-9]+$/.test(id));
  console.log(`Original invocation=${id}`);
  return id;
}

interface CrashCase {
  kind: Exclude<FaultKind, 'outbox'>;
  point: Extract<FaultPoint, 'before-commit' | 'after-commit'>;
  restartCore: boolean;
}

/** One public submission, one exact fence; never submit again to recover. */
async function publicCrash(
  core: CoreDB,
  fleet: FleetDB,
  token: string,
  c: CrashCase,
): Promise<void> {
  const api = client(token);
  const node = await createPlacedNode(token);
  const primary = await invite(token, node);
  const pending = await invite(token, node);
  const enrollment = await enroll(node, primary);
  await bound(api, primary.id);
  const bindingId = `fleet:${primary.id}`;
  const operationId = unlinkOperationId(bindingId);
  console.log(`Fixture binding=${bindingId} operation=${operationId}`);
  const path = arm(c.kind, operationId, c.point);
  const stopped: Service[] = [];
  const operations = fleet.collection<{
    _id: string;
    unlinked?: boolean;
    completion?: { target_state: string };
  }>('identity_enrollment_gate_operations');
  const gates = fleet.collection<{
    _id: string;
    status: string;
    pending_operation_id?: string;
  }>('identity_enrollment_gates');
  const projection = core.collection('agent_management_fleet_bindings');
  const outcomes = core.collection<{ _id: string }>(
    'agent_management_unlink_outcomes',
  );
  try {
    const submission = await api(
      `asset-associations/${bindingId}/unlink`,
      202,
      'POST',
    );
    assert.equal(submission.operation_id, operationId);
    await waitBarrier(path);
    const observed = Date.now();
    const invocation = await originalInvocation(operationId);
    await assertPending(invocation);
    const operation = await operations.findOne({ _id: operationId });
    const gate = await gates.findOne({ _id: node });
    assert(operation && gate);
    const completedGate = c.kind === 'complete';
    const revoked =
      completedGate || (c.kind === 'unlink' && c.point === 'after-commit');
    assert.equal(operation.unlinked === true, revoked);
    assert.equal(gate.status, completedGate ? 'OPEN' : 'CLOSED');
    assert.equal(
      gate.pending_operation_id,
      completedGate ? undefined : operationId,
    );
    if (completedGate) assert.equal(operation.completion?.target_state, 'OPEN');
    await assertPair(fleet, enrollment, revoked ? 'REVOKED' : 'ACTIVE');
    await assertInvitation(fleet, pending, revoked ? 'CANCELLED' : 'PENDING');
    assert.equal(
      await projection.countDocuments({
        bindingId,
        status: completedGate ? 'revoked' : 'active',
      }),
      1,
    );
    assert.equal(await bindingAudit(core, bindingId, 2), completedGate ? 1 : 0);
    assert.equal(await outcomes.countDocuments({ _id: operationId }), 0);
    assert(Date.now() - observed < 12_000, 'Barrier observation took too long');
    // Kill Fleet while its exact persistence barrier is still blocked. The
    // optional Core crash occurs before restarting Fleet, not after recovery.
    stopped.push('fleet-manager');
    assertLiveBarrier(path);
    kill('fleet-manager');
    assert(!running('fleet-manager'));
    if (c.restartCore) {
      stopped.push('core-backend');
      kill('core-backend');
      assert(!running('core-backend'));
      assert.equal(
        await projection.countDocuments({ bindingId, status: 'active' }),
        1,
      );
    }
    await restartStopped(stopped.slice().reverse());
    await waitCore();
    await until(
      'original public operation completion',
      async () =>
        (await api(`operations/${operationId}`)).status === 'COMPLETED',
      120_000,
    );
    assert.equal(record(await attach(invocation)).stage, 'COMPLETED');
    assert.equal(
      (await api(`asset-associations/${bindingId}`)).association_status,
      'REVOKED',
    );
    await assertPair(fleet, enrollment, 'REVOKED');
    await assertInvitation(fleet, pending, 'CANCELLED');
    const finalGate = await gates.findOne({ _id: node });
    assert(
      finalGate &&
        finalGate.status === 'OPEN' &&
        !finalGate.pending_operation_id,
    );
    assert.equal(
      (await operations.findOne({ _id: operationId }))?.completion
        ?.target_state,
      'OPEN',
    );
    assert.equal(await bindingAudit(core, bindingId, 1), 1);
    assert.equal(await bindingAudit(core, bindingId, 2), 1);
    assert.equal(
      await outcomes.countDocuments({
        _id: operationId,
        'outcome.stage': 'COMPLETED',
        'outcome.bindingId': bindingId,
      }),
      1,
    );
    // A replacement generation must survive a historical public request.
    const replacement = await enroll(
      node,
      await invite(token, node, enrollment.agentId),
      enrollment.agentId,
    );
    await bound(api, replacement.invitationId);
    const before = await nodeSnapshot(fleet, node);
    const duplicate = await api(
      `asset-associations/${bindingId}/unlink`,
      202,
      'POST',
    );
    assert.equal(duplicate.operation_id, operationId);
    assert.equal((await api(`operations/${operationId}`)).status, 'COMPLETED');
    assert.deepEqual(await nodeSnapshot(fleet, node), before);
    await assertPair(fleet, replacement, 'ACTIVE');
    assert.equal(await bindingAudit(core, bindingId, 2), 1);
  } finally {
    // Restore processes only; never compensate unknown business state.
    try {
      if (stopped.length) await restartStopped(stopped.slice().reverse());
    } finally {
      disarm(path);
    }
  }
}

async function main(): Promise<void> {
  const token = await preflight();
  assert.equal(process.env.DURABILITY_FLEET_API_ENABLED, 'true');
  assert.equal(process.env.DURABILITY_CRASH_TEST_ENABLED, 'true');
  assertFaultBuild();
  requireIsolatedPort('fleet-manager', 18081, 38081);
  const conn = mongoose.createConnection(
    `mongodb://127.0.0.1:37017/${DB}?directConnection=true`,
    {
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 5000,
    },
  );
  try {
    await conn.asPromise();
    const core = conn.db;
    assert(core && core.databaseName === DB);
    await withFleetDatabase(async (fleet) => {
      await scenario(
        'TA5 Core outage after invitation, Fleet commits and recovers',
        () => coreOutage(core, fleet, token),
      );
      for (const point of ['after-claim', 'before-ack'] as const)
        await scenario(`TA5 dispatcher ${point}`, () =>
          dispatcherCrash(core, fleet, token, point),
        );
      const cases: CrashCase[] = [
        { kind: 'close', point: 'after-commit', restartCore: false },
        { kind: 'unlink', point: 'before-commit', restartCore: false },
        { kind: 'unlink', point: 'after-commit', restartCore: true },
        { kind: 'complete', point: 'after-commit', restartCore: false },
      ];
      for (const c of cases)
        await scenario(`TA7 ${c.kind}/${c.point}`, () =>
          publicCrash(core, fleet, token, c),
        );
    });
  } finally {
    await conn.close();
  }
}
runSuite('FM11-B public recovery', main);

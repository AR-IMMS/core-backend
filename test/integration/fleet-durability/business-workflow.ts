import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import {
  unlinkOperationId,
  type AgentUnlinkWorkflowInput,
} from '../../../src/modules/agent-management/presentation/restate/agent-unlink-workflow.types';
import { isRecord } from './contracts/fleet-lifecycle.contract';
import { withFleetDatabase } from './support/durability.assertions';
import {
  assertPair,
  assertInvitation,
  nodeSnapshot,
} from './support/technical.assertions';
import {
  assertRecovery,
  enrolledFixture,
  enroll,
  invite,
  type Enrollment,
} from './support/enrollment.fixture';
import { CORE_API, requestJson } from './support/invocation.client';
import { preflight, runSuite, scenario } from './support/runner';
import { requireIsolatedPort, until } from './support/docker.driver';

const INGRESS = 'http://127.0.0.1:38000';
const ADMIN = 'http://127.0.0.1:39070';
const DB = 'ar_imms_core_durability_test';

/** Verify a real signed private native workflow before making any mutations. */
async function verifyWorkflow(): Promise<void> {
  const workflow = await requestJson(
    `${ADMIN}/services/AgentUnlinkWorkflow`,
    200,
  );

  assert(
    isRecord(workflow) &&
      workflow.public === false &&
      workflow.ty === 'Workflow',
  );

  assert(Array.isArray(workflow.handlers));

  for (const name of ['run', 'getStatus']) {
    assert(
      workflow.handlers.some(
        (handler: unknown) =>
          isRecord(handler) &&
          handler.name === name &&
          handler.public === false,
      ),
    );

    const response = await fetch(
      `${INGRESS}/AgentUnlinkWorkflow/nonexistent-test-key/${name}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      },
    );

    assert.equal(response.status, 400);
    assert.equal(response.headers.get('x-restate-error-source'), 'ingress');

    await response.body?.cancel();
  }

  // Verify that the deployed test caller supports the D01 workflow.
  const caller = await requestJson(`${ADMIN}/services/FleetLifecycleTest`, 200);

  assert(isRecord(caller) && Array.isArray(caller.handlers));

  for (const name of ['runAgentUnlink', 'getAgentUnlinkStatus']) {
    assert(
      caller.handlers.some(
        (handler: unknown) =>
          isRecord(handler) && handler.name === name && handler.public === true,
      ),
      `Missing D01 test caller handler: ${name}`,
    );
  }
}

/** Synchronize through Core's authenticated human API, not direct DB writes. */
async function synchronize(
  token: string,
  enrollment: Enrollment,
): Promise<string> {
  const response = await fetch(
    `${CORE_API}/agent-fleet-invitations/${enrollment.invitationId}/synchronize`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
      redirect: 'error',
    },
  );

  // The existing Nest POST uses 201 by default; its OpenAPI specifies 200.
  assert(
    [200, 201].includes(response.status),
    'Unexpected synchronization HTTP status',
  );

  const body: unknown = await response.json();

  assert(isRecord(body) && isRecord(body.data));

  assert(
    body.data.status === 'BOUND' &&
      body.data.asset_association_id === `fleet:${enrollment.invitationId}`,
  );

  return body.data.asset_association_id;
}

/** Invoke the isolated test caller through Restate ingress. */
function call(
  handler: 'runAgentUnlink' | 'getAgentUnlinkStatus',
  body: unknown,
): Promise<unknown> {
  return requestJson(`${INGRESS}/FleetLifecycleTest/${handler}`, 200, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** Tests only: actor attribution comes from the authenticated test token's subject. */
function actorId(token: string): string {
  const claims: unknown = JSON.parse(
    Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
  );

  assert(
    isRecord(claims) && typeof claims.sub === 'string' && claims.sub.length > 0,
  );

  return claims.sub;
}

/** Real private Workflow -> Core business stores -> native Fleet lifecycle. */
async function main(): Promise<void> {
  const token = await preflight();

  requireIsolatedPort('fleet-manager', 18081, 38081);

  await scenario('D01 registration and private ingress', verifyWorkflow);

  const conn = mongoose.createConnection(
    `mongodb://127.0.0.1:37017/${DB}?directConnection=true`,
    {
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 5_000,
      socketTimeoutMS: 10_000,
    },
  );

  try {
    await conn.asPromise();

    const core = conn.db;

    assert(core && core.databaseName === DB);

    await withFleetDatabase(async (fleet) => {
      const { enrollment, pending } = await enrolledFixture(token);
      const bindingId = await synchronize(token, enrollment);

      const input: AgentUnlinkWorkflowInput = {
        bindingId,
        nodeId: enrollment.nodeId,
        actorId: actorId(token),
        requestId: randomUUID(),
      };

      const operationId = unlinkOperationId(bindingId);

      console.log(`Workflow operation=${operationId}`);

      const bindingFilter = {
        bindingId,
        nodeId: enrollment.nodeId,
        fleetBindingId: enrollment.enrollmentId,
      };

      const enrollmentFilter = {
        invitationId: enrollment.invitationId,
        fleetBindingId: enrollment.enrollmentId,
      };

      const auditFilter = {
        'fact.resource.id': bindingId,
        'fact.resource.sequence': 2,
        'fact.payload.action': 'agent_management.fleet_binding.revoked',
      };

      await scenario(
        'D01 native unlink and duplicate workflow submission',
        async () => {
          assert.equal(
            await core
              .collection('agent_management_fleet_bindings')
              .countDocuments({ ...bindingFilter, status: 'active' }),
            1,
          );

          // Native Restate workflows accept only one run per workflow key.
          // A concurrent duplicate submission is expected to return 409.
          const results = await Promise.allSettled([
            call('runAgentUnlink', input),
            call('runAgentUnlink', input),
          ]);

          const accepted = results.filter(
            (result): result is PromiseFulfilledResult<unknown> =>
              result.status === 'fulfilled',
          );

          const rejected = results.filter(
            (result): result is PromiseRejectedResult =>
              result.status === 'rejected',
          );

          assert.equal(accepted.length, 1);
          assert.equal(rejected.length, 1);

          assert.match(
            String(rejected[0].reason),
            /Expected HTTP 200, got 409/,
          );

          console.log('PASS: duplicate workflow submission rejected');

          const first = accepted[0].value;

          assert(
            isRecord(first) &&
              first.stage === 'COMPLETED' &&
              first.operationId === operationId,
          );

          // Read the canonical status instead of resubmitting the workflow.
          assert.deepEqual(
            await call('getAgentUnlinkStatus', bindingId),
            first,
          );

          assert.equal(
            await core
              .collection('agent_management_fleet_bindings')
              .countDocuments({
                ...bindingFilter,
                status: 'revoked',
                revocationOperationId: operationId,
              }),
            1,
          );

          assert.equal(
            await core
              .collection('agent_management_fleet_operations')
              .countDocuments({
                ...enrollmentFilter,
                status: 'REVOKED',
                revocationOperationId: operationId,
              }),
            1,
          );

          assert.equal(
            await core
              .collection('platform_event_outbox')
              .countDocuments(auditFilter),
            1,
          );

          const outboxEntry = await core
            .collection('platform_event_outbox')
            .findOne(auditFilter);

          assert(isRecord(outboxEntry) && isRecord(outboxEntry.fact));

          const eventId = outboxEntry.fact.event_id;

          assert(typeof eventId === 'string' && eventId.length > 0);

          await until(
            'audit delivery',
            async () =>
              (await core.collection('audit_records').countDocuments({
                eventId,
                'resource.id': bindingId,
                'resource.type': 'agent-management.fleet-binding',
                action: 'agent_management.fleet_binding.revoked',
              })) === 1,
          );

          console.log('PASS: exact audit fact delivered');

          await assertPair(fleet, enrollment, 'REVOKED');
          await assertInvitation(fleet, pending, 'CANCELLED');
          await assertRecovery(enrollment, 401);

          const operation = await fleet
            .collection<{
              _id: string;
              unlinked: boolean;
              completion?: {
                target_state: 'OPEN' | 'CLOSED';
              };
            }>('identity_enrollment_gate_operations')
            .findOne(
              { _id: operationId },
              {
                projection: {
                  unlinked: 1,
                  'completion.target_state': 1,
                },
              },
            );

          assert(operation && operation.unlinked === true);

          assert(
            isRecord(operation.completion) &&
              operation.completion.target_state === 'OPEN',
          );
        },
      );

      await scenario(
        'D01 historical workflow does not revoke replacement generation',
        async () => {
          const replacement = await enroll(
            enrollment.nodeId,
            await invite(token, enrollment.nodeId, enrollment.agentId),
            enrollment.agentId,
          );

          const replacementBinding = await synchronize(token, replacement);

          const before = await nodeSnapshot(fleet, enrollment.nodeId);

          // A completed workflow cannot be submitted again under the
          // same key while its execution is retained by Restate.
          await assert.rejects(
            () => call('runAgentUnlink', input),
            /Expected HTTP 200, got 409/,
          );

          // Retrieve the original workflow outcome without re-execution.
          const replay = await call('getAgentUnlinkStatus', bindingId);

          assert(
            isRecord(replay) &&
              replay.stage === 'COMPLETED' &&
              replay.operationId === operationId,
          );

          console.log('PASS: historical workflow submission rejected');

          assert.deepEqual(
            await nodeSnapshot(fleet, enrollment.nodeId),
            before,
          );

          await assertPair(fleet, replacement, 'ACTIVE');

          assert.equal(
            await core
              .collection('agent_management_fleet_bindings')
              .countDocuments({
                bindingId: replacementBinding,
                status: 'active',
                fleetBindingId: replacement.enrollmentId,
              }),
            1,
          );

          assert.equal(
            await core
              .collection('platform_event_outbox')
              .countDocuments(auditFilter),
            1,
          );

          const replacementResult = await call('runAgentUnlink', {
            ...input,
            bindingId: replacementBinding,
            requestId: randomUUID(),
          });

          assert(
            isRecord(replacementResult) &&
              replacementResult.stage === 'COMPLETED' &&
              replacementResult.operationId ===
                unlinkOperationId(replacementBinding),
          );

          await assertPair(fleet, replacement, 'REVOKED');
        },
      );
    });
  } finally {
    await conn.close();
  }
}

runSuite('D01 native business workflow', main);

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  assertCloseResponse,
  assertCompletion,
} from './contracts/fleet-lifecycle.contract';
import { withFleetDatabase } from './support/durability.assertions';
import {
  assertExchangeRejected,
  assertRecovery,
  enrolledFixture,
  enroll,
  invite,
  createPlacedNode,
} from './support/enrollment.fixture';
import {
  acquire,
  acquisitionRequest,
  complete,
  completionRequest,
  unlink,
  unlinkRequest,
} from './support/technical.lifecycle';
import {
  assertInvitation,
  assertPair,
  assertTechnicalState,
  nodeSnapshot,
} from './support/technical.assertions';
import { invoke } from './support/invocation.client';
import { preflight, runSuite, scenario } from './support/runner';
import { assertIdentityRejection } from './support/security.probe';
import {
  requireIsolatedPort,
  isolatedContainer,
  docker,
} from './support/docker.driver';
import { tlsPost } from './support/tls.client';

/** TA2 exercises real enrollment, security, exact fences and historical replay. */
async function main(): Promise<void> {
  const token = await preflight();
  requireIsolatedPort('fleet-manager', 18081, 38081);
  // Ensure enrollment is reachable over verified TLS before creating assets.
  await scenario(
    'B03-B06: unsigned/malformed/untrusted identity rejected',
    () => {
      assertIdentityRejection();
      const fleet = isolatedContainer('fleet-manager');
      const env = docker([
        'inspect',
        '--format',
        '{{range .Config.Env}}{{if eq . "RESTATE_ALLOW_UNSIGNED_REQUESTS=false"}}{{println .}}{{end}}{{end}}',
        fleet,
      ]);
      assert.equal(env, 'RESTATE_ALLOW_UNSIGNED_REQUESTS=false');
    },
  );
  await scenario(
    'B11-B12: removed Core internal REST revoke/unlink routes return 404',
    async () => {
      const legacy = await tlsPost(
        'fleet',
        `/internal/v1/agents/${randomUUID()}/revoke`,
        {},
      );
      assert.equal(legacy.status, 404);
      const removed = await tlsPost(
        'fleet',
        `/internal/v1/nodes/${randomUUID()}/unlink`,
        {},
      );
      assert.equal(removed.status, 404);
    },
  );
  await withFleetDatabase(async (db) => {
    const { enrollment: original, pending } = await enrolledFixture(token);
    const nodeId = original.nodeId;
    const otherNode = await createPlacedNode(token);
    const otherBefore = await nodeSnapshot(db, otherNode);
    await assertPair(db, original, 'ACTIVE');
    await assertInvitation(db, pending, 'PENDING');
    await assertRecovery(original, 200);
    const request = acquisitionRequest(nodeId);
    const closed = await acquire(original, request);
    const cmd = unlinkRequest(closed, original);
    await assertTechnicalState(db, closed, original, false);

    await scenario(
      'A07-A13/D01-D07: invalid identity, fence, schema and competing gate',
      async () => {
        const before = await nodeSnapshot(db, nodeId);
        await invoke('closeGate', { ...request, schema_version: 1 }, 400);
        await invoke('closeGate', { ...request, node_id: '' }, 400);
        await invoke('closeGate', { ...request, operation_id: ' ' }, 400);
        await invoke(
          'closeGate',
          { ...request, operation_id: 'x'.repeat(129) },
          400,
        );
        await invoke('closeGate', { schema_version: 2, node_id: nodeId }, 400);
        await invoke('closeGate', { ...request, node_id: otherNode }, 409);
        await invoke('closeGate', acquisitionRequest(nodeId), 409);
        await invoke('unlink', { ...cmd, operation_id: randomUUID() }, 404);
        await invoke('unlink', { ...cmd, node_id: otherNode }, 409);
        await invoke('unlink', { ...cmd, agent_id: randomUUID() }, 409);
        await invoke(
          'unlink',
          { ...cmd, expected_binding_id: randomUUID() },
          409,
        );
        await invoke(
          'unlink',
          { ...cmd, gate_version: closed.version + 1 },
          409,
        );
        await invoke('unlink', { ...cmd, gate_version: 0 }, 400);
        await invoke('unlink', { ...cmd, gate_version: -1 }, 400);
        await invoke(
          'unlink',
          { ...cmd, gate_version: Number.MAX_SAFE_INTEGER + 1 },
          400,
        );
        await invoke(
          'completeGate',
          { ...completionRequest(closed), state: 'INVALID' },
          400,
        );
        await invoke(
          'completeGate',
          { ...completionRequest(closed), version: closed.version + 1 },
          409,
        );
        assert.deepEqual(await nodeSnapshot(db, nodeId), before);
        assert.deepEqual(await nodeSnapshot(db, otherNode), otherBefore);
        await assertTechnicalState(db, closed, original, false);
      },
    );
    await scenario(
      'C01-C09: closed gate rejects exchange; atomic technical unlink',
      async () => {
        await assertExchangeRejected(pending, 401);
        await assertInvitation(db, pending, 'PENDING');
        await unlink(closed, original);
        await assertTechnicalState(db, closed, original, true);
        await assertInvitation(db, pending, 'CANCELLED');
        await assertRecovery(original, 401);
        await assertExchangeRejected(pending, 401);
        assert.deepEqual(await nodeSnapshot(db, otherNode), otherBefore);
      },
    );
    await scenario(
      'C10/E01-E07: canonical close, unlink and completion',
      async () => {
        const before = await nodeSnapshot(db, nodeId);
        assert.deepEqual(await invoke('closeGate', request), closed);
        await unlink(closed, original);
        await invoke(
          'unlink',
          { ...cmd, expected_binding_id: randomUUID() },
          409,
        );
        assert.deepEqual(await nodeSnapshot(db, nodeId), before);
        await complete(closed);
        await assertTechnicalState(db, closed, original, true, 'OPEN');
        const done = await nodeSnapshot(db, nodeId);
        await complete(closed);
        await unlink(closed, original);
        await invoke('completeGate', completionRequest(closed, 'CLOSED'), 409);
        assert.deepEqual(await nodeSnapshot(db, nodeId), done);
      },
    );
    await scenario(
      'E08-E12: replay after same and different Agent enrollment',
      async () => {
        for (const sameAgent of [true, false]) {
          const replacement = await enroll(
            nodeId,
            await invite(
              token,
              nodeId,
              sameAgent ? original.agentId : undefined,
            ),
            sameAgent ? original.agentId : randomUUID(),
          );
          assert.notEqual(replacement.enrollmentId, original.enrollmentId);
          assert.notEqual(replacement.opampId, original.opampId);
          assert.notEqual(replacement.otlpId, original.otlpId);
          const activeBefore = await nodeSnapshot(db, nodeId);
          // Each invoke uses a new Restate invocation: this tests Mongo canonical replay.
          await unlink(closed, original);
          await complete(closed);
          assert.deepEqual(await invoke('closeGate', request), closed);
          assert.deepEqual(await nodeSnapshot(db, nodeId), activeBefore);
          await assertPair(db, replacement, 'ACTIVE');
          await assertPair(db, original, 'REVOKED');
          await assertRecovery(original, 401);
          await assertRecovery(replacement, 200);
          const current = await acquire(replacement);
          const owned = await nodeSnapshot(db, nodeId);
          await unlink(closed, original);
          await complete(closed);
          assert.deepEqual(await nodeSnapshot(db, nodeId), owned);
          await unlink(current, replacement);
          await complete(current);
          await assertTechnicalState(db, current, replacement, true, 'OPEN');
        }
      },
    );
    await scenario(
      'D08/C11: completion before unlink and CLOSED state preservation',
      async () => {
        const next = await enroll(nodeId, await invite(token, nodeId));
        const gate = await acquire(next);
        await complete(gate, 'CLOSED');
        await assertTechnicalState(db, gate, next, false, 'CLOSED');
        const before = await nodeSnapshot(db, nodeId);
        await invoke('unlink', unlinkRequest(gate, next), 409);
        assert.deepEqual(await nodeSnapshot(db, nodeId), before);
        const second = acquisitionRequest(nodeId);
        const response = await invoke('closeGate', second);
        assertCloseResponse(response, second);
        assert.equal(response.previous_state, 'CLOSED');
        assert.deepEqual(response.active_binding, {
          installation_id: next.agentId,
          binding_id: next.enrollmentId,
        });
        await unlink(response, next);
        await complete(response, 'CLOSED');
        await assertTechnicalState(db, response, next, true, 'CLOSED');
        assertCompletion(
          await invoke('completeGate', completionRequest(response, 'CLOSED')),
        );
      },
    );
  });
}
runSuite('TA2 correctness', main);

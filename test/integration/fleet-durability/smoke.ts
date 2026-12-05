import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  assertCloseResponse,
  assertCompletion,
  type CloseGateRequest,
  type CompleteGateRequest,
  type UnlinkRequest,
} from './contracts/fleet-lifecycle.contract';
import { createEmptyNode } from './support/lifecycle.fixture';
import { assertIsolatedDeployment } from './support/isolation';
import {
  assertFreshNode,
  assertEmptyGate,
  withFleetDatabase,
} from './support/durability.assertions';
import {
  assertPrivateIngress,
  invoke,
  verifyRegistration,
} from './support/invocation.client';

/** Exercise real native RPC, a terminal conflict and historical gate replay. */
async function main(): Promise<void> {
  if (process.env.DURABILITY_TEST_ENABLED !== 'true') {
    throw new Error('Explicit durability test activation is required');
  }
  const token = process.env.DURABILITY_CORE_TOKEN;
  if (!token?.trim()) throw new Error('DURABILITY_CORE_TOKEN is required');
  assertIsolatedDeployment();
  await verifyRegistration();
  await assertPrivateIngress();
  console.log('PASS: registered definitions and private ingress');

  const runId = randomUUID();
  await withFleetDatabase(async (db) => {
    const nodeId = await createEmptyNode(token, runId);
    const request: CloseGateRequest = {
      schema_version: 1,
      node_id: nodeId,
      operation_id: randomUUID(),
    };
    console.log(`Fixture node=${nodeId} operation=${request.operation_id}`);
    await assertFreshNode(db, nodeId);
    const closed = await invoke('closeGate', request);
    assertCloseResponse(closed, request);
    assert.equal(closed.previous_state, 'OPEN');
    assert.equal(closed.active_binding, null);
    await assertEmptyGate(db, closed, false);
    assert.deepEqual(await invoke('closeGate', request), closed);
    await assertEmptyGate(db, closed, false);
    console.log('PASS: nullable acquisition and canonical close replay');

    const invalidUnlink: UnlinkRequest = {
      ...request,
      agent_id: randomUUID(),
      expected_binding_id: randomUUID(),
      gate_version: closed.version,
    };
    await invoke('unlink', invalidUnlink, 409);
    await assertEmptyGate(db, closed, false);
    console.log('PASS: terminal unlink conflict without mutation');

    const completion: CompleteGateRequest = {
      ...request,
      version: closed.version,
      state: 'OPEN',
    };
    assertCompletion(await invoke('completeGate', completion));
    await assertEmptyGate(db, closed, true);
    assertCompletion(await invoke('completeGate', completion));
    assert.deepEqual(await invoke('closeGate', request), closed);
    await assertEmptyGate(db, closed, true);
    console.log('PASS: fenced completion and historical replay');
  });
  console.log('TA1 runtime smoke PASS');
}

// Do not print remote response bodies, stack traces or authentication headers.
void main().catch((error: unknown) => {
  if (error instanceof Error) {
    console.error(`[TA1 FAILED] ${error.name}: ${error.message}`);
    console.error(error.stack);
  } else {
    console.error('[TA1 FAILED] Unexpected non-Error exception');
  }

  process.exitCode = 1;
});

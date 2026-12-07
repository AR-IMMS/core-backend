import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  assertCloseResponse,
  assertCompletion,
  type CloseGateResponse,
  type CloseGateRequest,
  type CompleteGateRequest,
  type GateState,
  type UnlinkRequest,
} from '../contracts/fleet-lifecycle.contract';
import type { Enrollment } from './enrollment.fixture';
import { invoke } from './invocation.client';

export function acquisitionRequest(nodeId: string): CloseGateRequest {
  return { schema_version: 2, node_id: nodeId, operation_id: randomUUID() };
}
export async function acquire(
  e: Enrollment,
  request = acquisitionRequest(e.nodeId),
): Promise<CloseGateResponse> {
  console.log(`Gate operation=${request.operation_id}`);
  const response = await invoke('closeGate', request);
  assertCloseResponse(response, request);
  assert.equal(response.previous_state, 'OPEN');
  assert.deepEqual(response.active_binding, {
    installation_id: e.agentId,
    binding_id: e.enrollmentId,
  });
  return response;
}
export function closeRequest(s: CloseGateResponse): CloseGateRequest {
  return {
    schema_version: 2,
    node_id: s.node_id,
    operation_id: s.operation_id,
  };
}
export function unlinkRequest(
  s: CloseGateResponse,
  e: Enrollment,
): UnlinkRequest {
  return {
    ...closeRequest(s),
    agent_id: e.agentId,
    expected_binding_id: e.enrollmentId,
    gate_version: s.version,
  };
}
export function completionRequest(
  s: CloseGateResponse,
  state: GateState = 'OPEN',
): CompleteGateRequest {
  return { ...closeRequest(s), version: s.version, state };
}
export async function unlink(
  s: CloseGateResponse,
  e: Enrollment,
): Promise<void> {
  assertCompletion(await invoke('unlink', unlinkRequest(s, e)));
}
export async function complete(
  s: CloseGateResponse,
  state: GateState = 'OPEN',
): Promise<void> {
  assertCompletion(await invoke('completeGate', completionRequest(s, state)));
}

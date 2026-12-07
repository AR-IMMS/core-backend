import type * as restate from '@restatedev/restate-sdk';

export type GateState = 'OPEN' | 'CLOSED';
export interface CloseGateRequest {
  schema_version: 2;
  node_id: string;
  operation_id: string;
}
export interface ActiveBinding {
  installation_id: string;
  binding_id: string;
}
export interface CloseGateResponse {
  node_id: string;
  operation_id: string;
  version: number;
  previous_state: GateState;
  active_binding: ActiveBinding | null;
}
export interface UnlinkRequest extends CloseGateRequest {
  agent_id: string;
  expected_binding_id: string;
  gate_version: number;
}
export interface CompleteGateRequest extends CloseGateRequest {
  version: number;
  state: GateState;
}
export interface Completion {
  completed: boolean;
}

/**
 * Remote Fleet handler signatures used by the native Restate client.
 * No local Fleet implementation is registered.
 */
export type FleetLifecycleContract = {
  CloseEnrollmentGate(
    ctx: restate.Context,
    request: CloseGateRequest,
  ): Promise<CloseGateResponse>;

  UnlinkInstallation(
    ctx: restate.Context,
    request: UnlinkRequest,
  ): Promise<Completion>;

  CompleteEnrollmentGate(
    ctx: restate.Context,
    request: CompleteGateRequest,
  ): Promise<Completion>;
};

export const FLEET_LIFECYCLE_NAME = 'FleetIdentityLifecycle';

/** Check a JSON object without assuming that the remote decoder validated it. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const SAFE_BOUNDED_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function validBoundedId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_BOUNDED_ID.test(value);
}

function validCanonicalUuid(value: unknown): value is string {
  return typeof value === 'string' && CANONICAL_UUID.test(value);
}

function validUuidV4(value: unknown): value is string {
  return typeof value === 'string' && UUID_V4.test(value);
}

/** Validate the exact immutable snapshot before passing a fence back to Go. */
export function assertCloseResponse(
  response: unknown,
  request: CloseGateRequest,
): asserts response is CloseGateResponse {
  if (
    !isRecord(response) ||
    !validBoundedId(response.node_id) ||
    !validBoundedId(response.operation_id) ||
    response.node_id !== request.node_id ||
    response.operation_id !== request.operation_id ||
    typeof response.version !== 'number' ||
    !Number.isSafeInteger(response.version) ||
    response.version <= 0 ||
    (response.previous_state !== 'OPEN' &&
      response.previous_state !== 'CLOSED') ||
    (response.active_binding !== null &&
      (!isRecord(response.active_binding) ||
        !validCanonicalUuid(response.active_binding.installation_id) ||
        !validUuidV4(response.active_binding.binding_id)))
  ) {
    throw new Error('Invalid Fleet acquisition snapshot');
  }
}

/** A successful technical step must explicitly acknowledge completion. */
export function assertCompletion(value: unknown): asserts value is Completion {
  if (!isRecord(value) || value.completed !== true) {
    throw new Error('Fleet did not acknowledge the technical operation');
  }
}

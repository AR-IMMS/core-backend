import assert from 'node:assert/strict';
import {
  FLEET_LIFECYCLE_NAME,
  isRecord,
} from '../contracts/fleet-lifecycle.contract';

export const CORE_API = 'http://127.0.0.1:38080/api/v1';
const ADMIN = 'http://127.0.0.1:39070';
const INGRESS = 'http://127.0.0.1:38000';
const CALLER = 'FleetLifecycleTest';

/** Bounded HTTP requests to the fixed isolated deployment; never log bodies. */
export async function requestJson(
  url: string,
  expectedStatus: number,
  init: RequestInit = {},
): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status !== expectedStatus) {
    throw new Error(`Expected HTTP ${expectedStatus}, got ${response.status}`);
  }
  const data: unknown = await response.json();
  return data;
}

/** Check the real registered definitions before submitting mutating requests. */
export async function verifyRegistration(): Promise<void> {
  const fleet = await requestJson(
    `${ADMIN}/services/${FLEET_LIFECYCLE_NAME}`,
    200,
  );
  assert(isRecord(fleet) && fleet.public === false && fleet.ty === 'Service');
  assert(Array.isArray(fleet.handlers));
  const handlers: unknown[] = fleet.handlers;
  assert.equal(handlers.length, 3);
  const names = handlers.map((handler) => {
    assert(isRecord(handler) && handler.public === false);
    assert(typeof handler.name === 'string');
    return handler.name;
  });
  assert.deepEqual(names.sort(), [
    'CloseEnrollmentGate',
    'CompleteEnrollmentGate',
    'UnlinkInstallation',
  ]);
  const caller = await requestJson(`${ADMIN}/services/${CALLER}`, 200);
  assert(isRecord(caller) && caller.public === true && caller.ty === 'Service');
}

/** Assert rejection at ingress, not merely a validation error in Fleet. */
export async function assertPrivateIngress(): Promise<void> {
  for (const handler of [
    'CloseEnrollmentGate',
    'UnlinkInstallation',
    'CompleteEnrollmentGate',
  ]) {
    const response = await fetch(
      `${INGRESS}/${FLEET_LIFECYCLE_NAME}/${handler}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      },
    );
    assert.equal(response.status, 400);
    assert.equal(response.headers.get('x-restate-error-source'), 'ingress');
    const body: unknown = await response.json();
    assert(
      isRecord(body) && body.message === 'the invoked service is not public',
    );
  }
}

/** Each call creates a new ingress invocation; DB replay is tested explicitly. */
export function invoke(
  handler: 'closeGate' | 'unlink' | 'completeGate',
  payload: unknown,
  expectedStatus = 200,
): Promise<unknown> {
  return requestJson(`${INGRESS}/${CALLER}/${handler}`, expectedStatus, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

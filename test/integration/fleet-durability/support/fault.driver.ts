import assert from 'node:assert/strict';
import {
  docker,
  isolatedContainer,
  running,
  until,
  waitRestate,
  type Service,
} from './docker.driver';
import { isRecord } from '../contracts/fleet-lifecycle.contract';

export type FaultKind = 'close' | 'unlink' | 'complete' | 'outbox';
export type FaultPoint =
  | 'before-transaction'
  | 'before-commit'
  | 'after-commit'
  | 'after-claim'
  | 'before-ack';
export type Handler = 'closeGate' | 'unlink' | 'completeGate';
const INGRESS = 'http://127.0.0.1:38000';

/** Do not allow fault tests against even an ordinary durability binary. */
export function assertFaultBuild(): void {
  const fleet = isolatedContainer('fleet-manager');
  assert.equal(
    docker(['inspect', '--format', '{{.Config.Image}}', fleet]),
    'ar-imms-local/fleet-manager:durability-faults',
  );
  assert.equal(
    docker([
      'inspect',
      '--format',
      '{{range .Config.Env}}{{if eq . "FM11_FAULTS_ENABLED=true"}}{{println .}}{{end}}{{end}}',
      fleet,
    ]),
    'FM11_FAULTS_ENABLED=true',
  );
}

export function marker(
  kind: FaultKind,
  operationId: string,
  point: FaultPoint,
): string {
  assert(
    /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{64})$/.test(
      operationId,
    ),
  );
  assert(
    kind === 'outbox'
      ? point === 'after-claim' || point === 'before-ack'
      : point === 'before-transaction' ||
          point === 'before-commit' ||
          point === 'after-commit',
  );
  return `/tmp/fm11-${kind}-${operationId}-${point}`;
}

/** Create a one-shot marker only inside the isolated Fleet container. */
export function arm(
  kind: FaultKind,
  operationId: string,
  point: FaultPoint,
): string {
  assertFaultBuild();
  const path = marker(kind, operationId, point);
  const fleet = isolatedContainer('fleet-manager');
  const result = docker([
    'exec',
    fleet,
    'sh',
    '-c',
    'if [ -e "$1.arm" ] || [ -e "$1.reached" ] || [ -e "$1.released" ]; then exit 1; fi; umask 077; touch "$1.arm"',
    'fm11',
    path,
  ]);
  assert.equal(result, '');
  return path;
}

export async function waitBarrier(path: string): Promise<void> {
  await until(
    'exact fault barrier',
    () => {
      const result = docker([
        'exec',
        isolatedContainer('fleet-manager'),
        'sh',
        '-c',
        'if [ -f "$1.reached" ] && [ ! -f "$1.arm" ] && [ ! -f "$1.released" ]; then echo reached; fi',
        'fm11',
        path,
      ]);
      return result === 'reached';
    },
    25_000,
  );
}

/** Reject stale markers or barriers that have already returned. */
export function assertLiveBarrier(path: string): void {
  assert.equal(
    docker([
      'exec',
      isolatedContainer('fleet-manager'),
      'sh',
      '-c',
      'if [ -f "$1.reached" ] && [ ! -f "$1.arm" ] && [ ! -f "$1.released" ] && [ "$(( $(date +%s) - $(stat -c %Y "$1.reached") ))" -lt 20 ]; then echo live; fi',
      'fm11',
      path,
    ]),
    'live',
    'Fault barrier no longer live',
  );
}

/** Submit once; attach to the original persisted invocation after a crash. */
export async function submit(
  handler: Handler,
  payload: unknown,
  key: string,
): Promise<string> {
  const response = await fetch(
    `${INGRESS}/restate/send/FleetLifecycleTest/${handler}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    },
  );
  assert(response.ok, `Restate submission failed with HTTP ${response.status}`);
  const body: unknown = await response.json();
  assert(
    isRecord(body) &&
      typeof body.invocationId === 'string' &&
      /^inv_[A-Za-z0-9]+$/.test(body.invocationId),
    'Invalid Restate invocation ID',
  );
  console.log(`Invocation=${body.invocationId}`);
  return body.invocationId;
}

/** Verify a pending output is not already a completed invocation. */
export async function assertPending(id: string): Promise<void> {
  const response = await fetch(
    `${INGRESS}/restate/output/${encodeURIComponent(id)}`,
    { signal: AbortSignal.timeout(4_000) },
  );
  await response.body?.cancel();
  // Restate returns 470 for a known invocation without a result. Do not
  // accept 404 (missing invocation), arbitrary network errors, or a success.
  assert.equal(response.status, 470, 'Expected known pending invocation');
}

/** Wait for the original invocation, not a fresh request with a new ID. */
export async function attach(id: string): Promise<unknown> {
  const response = await fetch(
    `${INGRESS}/restate/attach/${encodeURIComponent(id)}`,
    { signal: AbortSignal.timeout(120_000), redirect: 'error' },
  );
  assert.equal(
    response.status,
    200,
    'Original invocation did not complete successfully',
  );
  const body: unknown = await response.json();
  return body;
}

/** Kill/restart only the exact service in the isolated Compose project. */
export function kill(service: Service): void {
  docker(['kill', '--signal=KILL', isolatedContainer(service)]);
}
export function start(service: Service): void {
  docker(['start', isolatedContainer(service)]);
}
export async function restartStopped(services: Service[]): Promise<void> {
  for (const service of services) {
    if (!running(service)) start(service);
  }
  await waitRestate();
}

/** Remove only an arm created by this scenario. Never complete business gates. */
export function disarm(path: string): void {
  if (running('fleet-manager')) {
    docker([
      'exec',
      isolatedContainer('fleet-manager'),
      'rm',
      '-f',
      `${path}.arm`,
    ]);
  }
}

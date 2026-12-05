import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

export type Service =
  | 'core-backend'
  | 'fleet-manager'
  | 'fleet-durability-caller'
  | 'restate'
  | 'mongodb'
  | 'otlp-ingress';
const PROJECT = 'ar-imms-durability';

/** Docker commands never operate on a name or ID supplied by the user. */
export function docker(args: string[], timeout = 15_000): string {
  try {
    return execFileSync('docker', args, {
      encoding: 'utf8',
      timeout,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    throw new Error(`Isolated Docker ${args[0]} failed`);
  }
}

export function isolatedContainer(service: Service): string {
  const id = docker([
    'ps',
    '-a',
    '--filter',
    `label=com.docker.compose.project=${PROJECT}`,
    '--filter',
    `label=com.docker.compose.service=${service}`,
    '--format',
    '{{.ID}}',
  ]);
  assert(/^[a-f0-9]{12,64}$/.test(id), `Expected one isolated ${service}`);
  return id;
}

export function requireIsolatedPort(
  service: Service,
  port: number,
  hostPort: number,
): void {
  assert.equal(
    docker(['port', isolatedContainer(service), `${port}/tcp`]),
    `127.0.0.1:${hostPort}`,
  );
}

/** A bounded observation loop, not an arbitrary delay used as evidence. */
export async function until(
  label: string,
  predicate: () => boolean | Promise<boolean>,
  timeout = 60_000,
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(250);
  }
  throw new Error(`Timed out: ${label}`);
}

export function running(service: Service): boolean {
  return (
    docker([
      'inspect',
      '--format',
      '{{.State.Running}}',
      isolatedContainer(service),
    ]) === 'true'
  );
}

export async function waitRestate(): Promise<void> {
  await until('Restate Admin ready', async () => {
    try {
      const response = await fetch(
        'http://127.0.0.1:39070/services/FleetIdentityLifecycle',
        { signal: AbortSignal.timeout(2_000) },
      );
      await response.body?.cancel();
      return response.status === 200;
    } catch {
      return false;
    }
  });
}

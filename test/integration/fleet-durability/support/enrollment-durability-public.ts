import assert from 'node:assert/strict';
import type { Connection } from 'mongoose';
import { isRecord } from '../contracts/fleet-lifecycle.contract';
import { CORE_API, requestJson } from './invocation.client';
import { until } from './docker.driver';

export const CORE_DB = 'ar_imms_core_durability_test';
export type CoreDB = NonNullable<Connection['db']>;

export function record(value: unknown): Record<string, unknown> {
  assert(isRecord(value));
  return value;
}

export function client(token: string) {
  return async (path: string, status = 200, method = 'GET') =>
    record(
      record(
        await requestJson(`${CORE_API}/fleet/${path}`, status, {
          method,
          headers: { Authorization: `Bearer ${token}` },
        }),
      ).data,
    );
}

/** Wait for the real Core HTTP listener after restarting its process. */
export async function waitCore(): Promise<void> {
  await until(
    'Core HTTP listener',
    async () => {
      try {
        const response = await fetch(`${CORE_API}/fleet/asset-associations`, {
          signal: AbortSignal.timeout(2000),
          redirect: 'error',
        });
        await response.body?.cancel();
        return response.status === 401;
      } catch {
        return false;
      }
    },
    90_000,
  );
}

export async function bound(
  api: ReturnType<typeof client>,
  id: string,
): Promise<void> {
  await until(
    'Core business binding',
    async () => (await api(`invitations/${id}`)).status === 'BOUND',
    120_000,
  );
}

export function bindingAudit(
  core: CoreDB,
  bindingId: string,
  sequence: number,
) {
  return core.collection('platform_event_outbox').countDocuments({
    'fact.resource.id': bindingId,
    'fact.resource.sequence': sequence,
  });
}

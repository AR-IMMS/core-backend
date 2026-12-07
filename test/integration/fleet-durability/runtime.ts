import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { withFleetDatabase } from './support/durability.assertions';
import {
  assertExchangeRejected,
  assertRecovery,
  enrolledFixture,
  enroll,
  invite,
  type Enrollment,
} from './support/enrollment.fixture';
import { acquire, complete, unlink } from './support/technical.lifecycle';
import {
  assertPair,
  assertTechnicalState,
} from './support/technical.assertions';
import { preflight, runSuite, scenario } from './support/runner';
import { requireIsolatedPort } from './support/docker.driver';
import { openProbe } from './support/opamp.probe';
import { tlsPost } from './support/tls.client';

/** Send an actual OTLP/HTTP JSON metric through the isolated authenticated ingress. */
async function telemetry(
  e: Enrollment,
  expected: number,
  bearer = e.otlpToken,
): Promise<void> {
  const metric = {
    resourceMetrics: [
      {
        resource: {
          attributes: [
            {
              key: 'service.name',
              value: { stringValue: 'fm11-durability-probe' },
            },
          ],
        },
        scopeMetrics: [
          {
            scope: { name: 'fm11.test' },
            metrics: [
              {
                name: 'fm11_durability_probe',
                gauge: {
                  dataPoints: [
                    {
                      timeUnixNano: (
                        BigInt(Date.now()) * 1_000_000n
                      ).toString(),
                      asInt: '1',
                      attributes: [
                        {
                          key: 'probe_run',
                          value: { stringValue: randomUUID() },
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
  };
  const result = await tlsPost('ingress', '/v1/metrics', metric, bearer);
  assert.equal(result.status, expected, 'OTLP ingress status');
}

async function main(): Promise<void> {
  const token = await preflight();
  requireIsolatedPort('fleet-manager', 18081, 38081);
  requireIsolatedPort('fleet-manager', 18082, 38082);
  // OTLP ingress is a separate real service; verify its project and mapped port.
  requireIsolatedPort('otlp-ingress', 4317, 34319);
  await withFleetDatabase(async (db) => {
    const { enrollment: original, pending } = await enrolledFixture(token);
    const { enrollment: control } = await enrolledFixture(token);
    const old = await openProbe(original.opampToken);
    try {
      const unaffected = await openProbe(control.opampToken);
      try {
        await scenario(
          'I01-I02: active OpAMP and OTLP accepted; wrong scope rejected',
          async () => {
            await old.check();
            await unaffected.check();
            await telemetry(original, 200);
            await telemetry(control, 200);
            await telemetry(original, 401, original.opampToken);
          },
        );
        const snapshot = await acquire(original);
        await unlink(snapshot, original);
        await assertTechnicalState(db, snapshot, original, true);
        await scenario(
          'I03-I07: revoked session disconnect, reconnect/OTLP/recovery rejected',
          async () => {
            await old.revoked();
            await telemetry(original, 401);
            await assertRecovery(original, 401);
            await assertExchangeRejected(pending, 401);
            await unaffected.check();
            await telemetry(control, 200);
            await assertPair(db, control, 'ACTIVE');
          },
        );
        await complete(snapshot);
        await scenario(
          'I08-I11/I13: new generations accepted, historical credentials rejected, control unaffected',
          async () => {
            for (const agentId of [original.agentId, randomUUID()]) {
              const replacement = await enroll(
                original.nodeId,
                await invite(
                  token,
                  original.nodeId,
                  agentId === original.agentId ? original.agentId : undefined,
                ),
                agentId,
              );
              const probe = await openProbe(replacement.opampToken);
              try {
                await probe.check();
                await telemetry(replacement, 200);
                await telemetry(original, 401);
                await unlink(snapshot, original); // Historical operation, fresh invocation.
                await probe.check();
                await assertPair(db, replacement, 'ACTIVE');
                await unaffected.check();
                const current = await acquire(replacement);
                await unlink(current, replacement);
                await probe.revoked();
                await complete(current);
                await assertTechnicalState(
                  db,
                  current,
                  replacement,
                  true,
                  'OPEN',
                );
              } finally {
                probe.close();
              }
            }
          },
        );
        const controlGate = await acquire(control);
        await unlink(controlGate, control);
        await unaffected.revoked();
        await complete(controlGate);
      } finally {
        unaffected.close();
      }
    } finally {
      old.close();
    }
  });
}
runSuite('TA4 runtime enforcement', main);

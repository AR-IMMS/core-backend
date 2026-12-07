import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  assertCloseResponse,
  assertCompletion,
} from './contracts/fleet-lifecycle.contract';
import { withFleetDatabase } from './support/durability.assertions';
import {
  enrolledFixture,
  enroll,
  invite,
  type Enrollment,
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
  type FleetDB,
} from './support/technical.assertions';
import { preflight, runSuite, scenario } from './support/runner';
import { requireIsolatedPort } from './support/docker.driver';
import { call, latency, settle, type Outcome } from './support/stress.client';

const PROFILES = {
  smoke: { concurrency: 2, rounds: 5 },
  standard: { concurrency: 8, rounds: 20 },
  heavy: { concurrency: 32, rounds: 50 },
} as const;

/** A fresh operation per round; independent calls have independent invocation IDs. */
async function contestedLifecycle(
  db: FleetDB,
  e: Enrollment,
  width: number,
  samples: Outcome[],
): Promise<void> {
  const requests = Array.from({ length: width }, () =>
    acquisitionRequest(e.nodeId),
  );
  const results = await settle(requests.map((r) => call('closeGate', r)));
  samples.push(...results);
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  const winner = results.findIndex((r) => r.status === 200);
  const closed = results[winner].body;
  assertCloseResponse(closed, requests[winner]);
  assert.deepEqual(closed.active_binding, {
    installation_id: e.agentId,
    binding_id: e.enrollmentId,
  });
  await assertTechnicalState(db, closed, e, false);
  const before = await nodeSnapshot(db, e.nodeId);
  const duplicates = await settle(
    Array.from({ length: width }, () => call('closeGate', requests[winner])),
  );
  samples.push(...duplicates);
  duplicates.forEach((r) => {
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, closed);
  });
  assert.deepEqual(await nodeSnapshot(db, e.nodeId), before);
  const command = unlinkRequest(closed, e);
  const unlinks = await settle(
    Array.from({ length: width }, (_, i) =>
      call(
        'unlink',
        i % 2 ? { ...command, expected_binding_id: randomUUID() } : command,
      ),
    ),
  );
  samples.push(...unlinks);
  unlinks.forEach((r, i) => {
    assert.equal(r.status, i % 2 ? 409 : 200);
    if (r.status === 200) assertCompletion(r.body);
  });
  await assertTechnicalState(db, closed, e, true);
  const committed = await nodeSnapshot(db, e.nodeId);
  await unlink(closed, e);
  assert.deepEqual(await nodeSnapshot(db, e.nodeId), committed);
  const completions = await settle(
    Array.from({ length: width }, () =>
      call('completeGate', completionRequest(closed)),
    ),
  );
  samples.push(...completions);
  completions.forEach((r) => {
    assert.equal(r.status, 200);
    assertCompletion(r.body);
  });
  await assertTechnicalState(db, closed, e, true, 'OPEN');
}

/** Both serializations of completion racing unlink are legal, but not partial effects. */
async function completionRace(
  db: FleetDB,
  e: Enrollment,
  samples: Outcome[],
): Promise<void> {
  const closed = await acquire(e);
  const results = await settle([
    call('unlink', unlinkRequest(closed, e)),
    call('completeGate', completionRequest(closed)),
  ]);
  samples.push(...results);
  assert.equal(results[1].status, 200);
  assertCompletion(results[1].body);
  if (results[0].status === 200) {
    assertCompletion(results[0].body);
    await assertTechnicalState(db, closed, e, true, 'OPEN');
  } else {
    await assertTechnicalState(db, closed, e, false, 'OPEN');
    const retry = await acquire(e);
    await unlink(retry, e);
    await complete(retry);
    await assertTechnicalState(db, retry, e, true, 'OPEN');
  }
}

async function main(): Promise<void> {
  const token = await preflight();
  requireIsolatedPort('fleet-manager', 18081, 38081);
  const selected = process.env.DURABILITY_STRESS_PROFILE ?? 'smoke';
  assert(
    selected === 'smoke' || selected === 'standard' || selected === 'heavy',
  );
  const { concurrency, rounds } = PROFILES[selected];
  console.log(
    `Stress profile=${selected} concurrency=${concurrency} rounds=${rounds}`,
  );
  const samples: Outcome[] = [];
  await withFleetDatabase(async (db) => {
    // Reuse two test Nodes over repeated enrollment generations; bounded data growth.
    const fixtures = await settle([
      enrolledFixture(token),
      enrolledFixture(token),
    ]);
    const [left, right] = fixtures;
    let current = [left.enrollment, right.enrollment];
    await scenario(
      'H01-H05/H09-H11: contested and independent lifecycle cycles',
      async () => {
        for (let round = 0; round < rounds; round++) {
          // Use two independent Nodes; full-width burst is tested separately.
          const width = Math.max(2, Math.floor(concurrency / 2));
          await settle(
            current.map((e, index) =>
              index === 0
                ? contestedLifecycle(db, e, width, samples)
                : completionRace(db, e, samples),
            ),
          );
          await assertPair(db, current[0], 'REVOKED');
          await assertPair(db, current[1], 'REVOKED');
          if (round === 0) {
            await assertInvitation(db, left.pending, 'CANCELLED');
            await assertInvitation(db, right.pending, 'CANCELLED');
          }
          console.log(`PASS round=${round + 1}/${rounds}`);
          if (round + 1 < rounds) {
            current = await settle(
              current.map(async (old) =>
                enroll(
                  old.nodeId,
                  await invite(token, old.nodeId, old.agentId),
                  old.agentId,
                ),
              ),
            );
          }
        }
      },
    );
    await scenario(
      'H11: full-width duplicate and competing burst',
      async () => {
        const e = await enroll(
          left.enrollment.nodeId,
          await invite(token, left.enrollment.nodeId, left.enrollment.agentId),
          left.enrollment.agentId,
        );
        await contestedLifecycle(db, e, concurrency, samples);
      },
    );
  });
  console.log(latency(samples));
}
runSuite('TA4 stress', main);

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  assertCloseResponse,
  assertCompletion,
  type CloseGateResponse,
} from './contracts/fleet-lifecycle.contract';
import { withFleetDatabase } from './support/durability.assertions';
import { enrolledFixture } from './support/enrollment.fixture';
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
  assertTechnicalState,
  nodeSnapshot,
  type FleetDB,
} from './support/technical.assertions';
import {
  arm,
  assertFaultBuild,
  assertPending,
  attach,
  disarm,
  kill,
  restartStopped,
  submit,
  waitBarrier,
  type FaultKind,
  type FaultPoint,
  type Handler,
} from './support/fault.driver';
import {
  docker,
  isolatedContainer,
  running,
  type Service,
} from './support/docker.driver';
import { preflight, runSuite, scenario } from './support/runner';

interface CrashCase {
  kind: FaultKind;
  point: FaultPoint;
  handler: Handler;
  operationId: string;
  payload: unknown;
  restart: Service[];
  atBarrier(): Promise<void>;
}

/** Barrier evidence + same invocation ID are required for a durability PASS. */
async function crashAt(c: CrashCase): Promise<unknown> {
  const path = arm(c.kind, c.operationId, c.point);
  const stopped: Service[] = [];
  try {
    const id = await submit(c.handler, c.payload, randomUUID());
    await waitBarrier(path);
    const observed = Date.now();
    await c.atBarrier();
    await assertPending(id);
    // Do not mistake a timed-out test barrier for a deterministic crash.
    assert(Date.now() - observed < 12_000, 'Barrier evidence took too long');
    for (const service of c.restart) {
      stopped.push(service);
      kill(service);
    }
    await restartStopped(stopped.slice().reverse());
    const result = await attach(id);
    console.log(`Recovered original invocation=${id}`);
    return result;
  } finally {
    // Restore infrastructure, not uncertain business state. No automatic gate completion.
    if (stopped.length) await restartStopped(stopped.slice().reverse());
    disarm(path);
  }
}

async function unlinkCrash(
  db: FleetDB,
  token: string,
  point: FaultPoint,
  restart: Service[],
): Promise<void> {
  const { enrollment: e, pending } = await enrolledFixture(token);
  const snapshot = await acquire(e);
  const initial = await nodeSnapshot(db, e.nodeId);
  const result = await crashAt({
    kind: 'unlink',
    point,
    handler: 'unlink',
    operationId: snapshot.operation_id,
    payload: unlinkRequest(snapshot, e),
    restart,
    atBarrier: async () => {
      const committed = point === 'after-commit';
      await assertTechnicalState(db, snapshot, e, committed);
      await assertInvitation(db, pending, committed ? 'CANCELLED' : 'PENDING');
      if (!committed)
        assert.deepEqual(await nodeSnapshot(db, e.nodeId), initial);
    },
  });
  assertCompletion(result);
  await assertTechnicalState(db, snapshot, e, true);
  await assertInvitation(db, pending, 'CANCELLED');
  const committed = await nodeSnapshot(db, e.nodeId);
  await unlink(snapshot, e);
  assert.deepEqual(await nodeSnapshot(db, e.nodeId), committed);
  await complete(snapshot);
  await assertTechnicalState(db, snapshot, e, true, 'OPEN');
}

async function closeAndCompleteCrash(
  db: FleetDB,
  token: string,
): Promise<void> {
  const { enrollment: e } = await enrolledFixture(token);
  const request = acquisitionRequest(e.nodeId);
  const initial = await nodeSnapshot(db, e.nodeId);
  // Close response is lost after the acquisition transaction commits. Read the
  // canonical operation and gate at the barrier, before the result can return.
  let observed: CloseGateResponse | undefined;
  const closed = await crashAt({
    kind: 'close',
    point: 'after-commit',
    handler: 'closeGate',
    operationId: request.operation_id,
    payload: request,
    restart: ['fleet-manager'],
    atBarrier: async () => {
      const op = await db
        .collection<{
          _id: string;
          transition: {
            version: number;
            previous_state: 'OPEN' | 'CLOSED';
            active_binding_id?: string;
            active_installation_id?: string;
          };
        }>('identity_enrollment_gate_operations')
        .findOne({ _id: request.operation_id });
      assert(op);
      const t = op.transition;
      assert(
        t.active_binding_id === e.enrollmentId &&
          t.active_installation_id === e.agentId,
      );
      observed = {
        node_id: e.nodeId,
        operation_id: request.operation_id,
        version: t.version,
        previous_state: t.previous_state,
        active_binding: {
          installation_id: e.agentId,
          binding_id: e.enrollmentId,
        },
      };
      await assertTechnicalState(db, observed, e, false);
      assert.notDeepEqual(await nodeSnapshot(db, e.nodeId), initial);
    },
  });
  assertCloseResponse(closed, request);
  assert.deepEqual(closed, observed);
  await assertTechnicalState(db, closed, e, false);
  await unlink(closed, e);
  const result = await crashAt({
    kind: 'complete',
    point: 'after-commit',
    handler: 'completeGate',
    operationId: closed.operation_id,
    payload: completionRequest(closed),
    restart: ['fleet-manager'],
    atBarrier: async () => {
      await assertTechnicalState(db, closed, e, true, 'OPEN');
    },
  });
  assertCompletion(result);
  await assertTechnicalState(db, closed, e, true, 'OPEN');
  const done = await nodeSnapshot(db, e.nodeId);
  await complete(closed);
  assert.deepEqual(await nodeSnapshot(db, e.nodeId), done);
}

/** Submit while the exact dependency is stopped, then attach to the same invocation. */
async function unavailable(
  db: FleetDB,
  token: string,
  service: 'fleet-manager' | 'mongodb',
): Promise<void> {
  const { enrollment: e, pending } = await enrolledFixture(token);
  const closed = await acquire(e);
  const before = await nodeSnapshot(db, e.nodeId);
  let id: string;
  try {
    docker(['stop', '--time', '2', isolatedContainer(service)], 20_000);
    assert(!running(service));
    // The original invocation is persisted even while its dependency is unavailable.
    id = await submit('unlink', unlinkRequest(closed, e), randomUUID());
    await assertPending(id);
    if (service === 'fleet-manager')
      assert.deepEqual(await nodeSnapshot(db, e.nodeId), before);
  } finally {
    await restartStopped([service]);
  }
  assertCompletion(await attach(id));
  await assertTechnicalState(db, closed, e, true);
  await assertInvitation(db, pending, 'CANCELLED');
  await complete(closed);
  await assertTechnicalState(db, closed, e, true, 'OPEN');
}

async function main(): Promise<void> {
  const token = await preflight();
  assertFaultBuild();
  if (process.env.DURABILITY_CRASH_TEST_ENABLED !== 'true')
    throw new Error('Explicit crash test activation required');
  await withFleetDatabase(async (db) => {
    await scenario('F01: invocation accepted while Fleet unavailable', () =>
      unavailable(db, token, 'fleet-manager'),
    );
    await scenario('F02: invocation accepted while MongoDB unavailable', () =>
      unavailable(db, token, 'mongodb'),
    );
    await scenario('G01: kill before unlink transaction', () =>
      unlinkCrash(db, token, 'before-transaction', ['fleet-manager']),
    );
    await scenario('G02: kill after unlink writes but before commit', () =>
      unlinkCrash(db, token, 'before-commit', ['fleet-manager']),
    );
    await scenario('G04: committed unlink, missing durable result', () =>
      unlinkCrash(db, token, 'after-commit', ['fleet-manager']),
    );
    await scenario(
      'G03/G05: committed gate acquisition/completion, lost result',
      () => closeAndCompleteCrash(db, token),
    );
    await scenario(
      'G07/G08/G10: restart Restate, caller and Fleet with pending original invocation',
      () =>
        unlinkCrash(db, token, 'after-commit', [
          'restate',
          'fleet-durability-caller',
          'fleet-manager',
        ]),
    );
  });
}
runSuite('TA3 recovery', main);

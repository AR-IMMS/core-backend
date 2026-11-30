import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createConnection, type Connection } from 'mongoose';
import type { OutboxWriterPort } from '@platform/events';
import { FinalizeAgentUnlinkUseCase } from '@modules/agent-management/application/unlink/finalize-agent-unlink.use-case';
import { FleetConflictError } from '@modules/agent-management/application/ports/fleet/fleet-errors';
import { resolveMongoTestConfig } from './mongodb-test-config';
import {
  setup,
  actor,
  occurredAt,
  type Fixture,
} from './agent-unlink.integration-fixture';

const bindingsName = 'agent_management_fleet_bindings';
const operationsName = 'agent_management_fleet_operations';

async function happyReplay(f: Fixture) {
  const { target, prepared, sync } = await f.enroll();
  await f.assertState(prepared, 'active');
  await sync.execute({ invitationId: target.invitationId, actor });
  await f.assertState(prepared, 'active');
  await f.finalize.execute({ prepared, actor, occurredAt });
  await f.assertState(prepared, 'revoked');
  const replay = await f.finalize.execute({
    prepared,
    actor,
    occurredAt: new Date(),
  });
  assert.deepEqual(replay.revokedAt, occurredAt);
  await f.assertState(prepared, 'revoked');
  await assert.rejects(
    sync.execute({ invitationId: target.invitationId, actor }),
    FleetConflictError,
  );
  const replacement = await f.enroll(target.nodeId, target.installationId);
  await f.finalize.execute({ prepared, actor, occurredAt });
  await f.assertState(prepared, 'revoked');
  await f.assertState(replacement.prepared, 'active');
  await f.finalize.execute({
    prepared: replacement.prepared,
    actor,
    occurredAt,
  });
  console.log(
    'PASS: binding lifecycle, exact replay, stale sync and re-enrollment',
  );
}

async function rollback(f: Fixture) {
  const { prepared } = await f.enroll();
  const failingOutbox: OutboxWriterPort = {
    append: async (fact, context) => {
      await f.outbox.append(fact, context);
      throw new Error('deterministic outbox failure after insert');
    },
  };
  const failingFinalize = new FinalizeAgentUnlinkUseCase(
    f.bindings,
    f.operations,
    f.unitOfWork,
    failingOutbox,
  );
  await assert.rejects(
    failingFinalize.execute({ prepared, actor, occurredAt }),
    /deterministic outbox failure/,
  );
  await f.assertState(prepared, 'active');
  await f.finalize.execute({ prepared, actor, occurredAt });
  await f.assertState(prepared, 'revoked');
  console.log(
    'PASS: actual MongoDB transaction rollback including audit insert',
  );
}

async function legacy(f: Fixture, connection: Connection) {
  const { target, prepared, sync } = await f.enroll();
  const db = connection.db;
  if (!db) throw new Error('MongoDB unavailable');
  await db
    .collection(bindingsName)
    .updateOne(
      { bindingId: target.bindingId },
      { $unset: { fleetBindingId: '' } },
    );
  await db
    .collection(operationsName)
    .updateOne(
      { invitationId: target.invitationId },
      { $unset: { fleetBindingId: '' } },
    );
  await assert.rejects(
    f.prepare.execute({
      bindingId: target.bindingId,
      nodeId: target.nodeId,
      operationId: prepared.operationId,
    }),
    FleetConflictError,
  );
  const mismatch = f.syncFor(target, prepared.enrollmentOperationId, () =>
    Promise.resolve({
      installationId: target.installationId,
      nodeId: target.nodeId,
      status: 'ACTIVE',
      fleetBindingId: randomUUID(),
    }),
  );
  await assert.rejects(
    mismatch.execute({ invitationId: target.invitationId, actor }),
    FleetConflictError,
  );
  assert.equal(
    (
      await db.collection(bindingsName).findOne({ bindingId: target.bindingId })
    )?.['fleetBindingId'],
    undefined,
  );
  await sync.execute({ invitationId: target.invitationId, actor });
  await f.assertState(prepared, 'active');
  await f.finalize.execute({ prepared, actor, occurredAt });
  console.log(
    'PASS: legacy fail-closed and verified backfill without duplicate audit',
  );
}

/** Delay a stale external read until after local business finalization commits. */
async function staleReadRace(f: Fixture) {
  const { target, prepared } = await f.enroll();
  let notifyRead!: () => void;
  let releaseRead!: () => void;
  const readReached = new Promise<void>((resolve) => {
    notifyRead = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const sync = f.syncFor(target, prepared.enrollmentOperationId, async () => {
    notifyRead();
    await blocked;
    return {
      installationId: target.installationId,
      nodeId: target.nodeId,
      status: 'ACTIVE',
      fleetBindingId: target.fleetBindingId,
    };
  });
  const attempt = sync.execute({ invitationId: target.invitationId, actor });
  // Attach a rejection observer immediately, before waiting on the barrier.
  const checked = assert.rejects(attempt, FleetConflictError);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('sync barrier timeout')),
        15000,
      );
    });
    await Promise.race([
      readReached,
      attempt.then(() => {
        throw new Error('sync completed before barrier');
      }),
      timeout,
    ]);
    await f.finalize.execute({ prepared, actor, occurredAt });
  } finally {
    clearTimeout(timer);
    releaseRead();
    await checked;
  }
  await f.assertState(prepared, 'revoked');
  console.log(
    'PASS: deterministic stale Fleet read cannot resurrect revoked business state',
  );
}

async function stress(f: Fixture) {
  const count = 8;
  for (let round = 0; round < 10; round++) {
    const { prepared } = await f.enroll();
    const competing = { ...prepared, operationId: randomUUID() };
    const outcomes = await Promise.allSettled(
      Array.from({ length: count }, (_, index) => {
        const target = index % 2 ? competing : prepared;
        return f.finalize.execute({ prepared: target, actor, occurredAt });
      }),
    );
    const succeeded = outcomes.filter(
      (result) => result.status === 'fulfilled',
    );
    assert.equal(succeeded.length, count / 2);
    const first = succeeded[0];
    if (!first || first.status !== 'fulfilled')
      throw new Error('no canonical success');
    const winner = first.value.operationId;
    assert.ok(
      winner === prepared.operationId || winner === competing.operationId,
    );
    for (const result of outcomes) {
      if (result.status === 'fulfilled')
        assert.equal(result.value.operationId, winner);
      else assert.ok(result.reason instanceof FleetConflictError);
    }
    await f.assertState({ ...prepared, operationId: winner }, 'revoked');
  }
  console.log(
    'PASS: 10 rounds x 8 concurrent finalizations; exactly one operation owner per binding',
  );
}

async function main() {
  const { uri } = resolveMongoTestConfig();
  // Never drop the database in the supplied URI: use a fresh random database.
  const dbName = `ar_imms_unlink_${randomUUID().replaceAll('-', '')}_test`;
  const connection = await createConnection(uri, {
    dbName,
    serverSelectionTimeoutMS: 5000,
  }).asPromise();
  let passed = false;
  try {
    console.log(`Phase C isolated database: ${dbName}`);
    const f = await setup(connection);
    await happyReplay(f);
    await rollback(f);
    await legacy(f, connection);
    await staleReadRace(f);
    await stress(f);
    passed = true;
    console.log('Phase C MongoDB integration PASS');
  } finally {
    try {
      if (passed) await connection.dropDatabase();
      else console.error(`Preserving failed test database: ${dbName}`);
    } finally {
      await connection.close();
    }
  }
}

void main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'Unexpected integration error',
  );
  process.exitCode = 1;
});

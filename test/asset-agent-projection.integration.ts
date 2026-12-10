import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createConnection, type Connection } from 'mongoose';
import type { OutboxWriterPort } from '@platform/events';
import { MongoUnitOfWork } from '@platform/events/infrastructure/mongodb/mongo-unit-of-work';
import {
  MongoOutboxStore,
  type MongoOutboxModel,
} from '@platform/events/infrastructure/mongodb/mongo-outbox.store';
import {
  OUTBOX_ENTRY_MODEL,
  OutboxEntrySchema,
} from '@platform/events/infrastructure/mongodb/outbox.schema';
import {
  ASSET_MODEL,
  ASSET_MODEL_MODEL,
  ASSET_TYPE_MODEL,
  AssetModelSchema,
  AssetSchema,
  AssetTypeSchema,
} from '@modules/asset-topology/infrastructure/mongodb/asset.schema';
import { MongoAssetStore } from '@modules/asset-topology/infrastructure/mongodb/mongo-asset.store';
import { ASSET_AGENT_PROJECTION_MIGRATION } from '@modules/asset-topology/infrastructure/mongodb/migrations/asset-agent-projection.migration';
import { NODE_LIFECYCLE_OPERATIONS_MIGRATION } from '@modules/asset-topology/infrastructure/mongodb/migrations/node-lifecycle-operations.migration';
import { NODE_LIFECYCLE_CASCADE_STAGES_MIGRATION } from '@modules/asset-topology/infrastructure/mongodb/migrations/node-lifecycle-cascade-stages.migration';
import { MongoNodeLifecycleOperationStore } from '@modules/asset-topology/infrastructure/mongodb/mongo-node-lifecycle-operation.store';
import { NodeLifecycleConflictError } from '@modules/asset-topology/application/lifecycle/node-lifecycle.errors';
import { FLEET_ENROLLMENT_OPERATION_MIGRATION } from '@modules/agent-management/infrastructure/mongodb/migrations/fleet-enrollment-operation.migration';
import { FLEET_BINDING_PROJECTION_MIGRATION } from '@modules/agent-management/infrastructure/mongodb/migrations/fleet-binding-projection.migration';
import { FLEET_BINDING_GENERATION_MIGRATION } from '@modules/agent-management/infrastructure/mongodb/migrations/fleet-binding-generation.migration';
import { MongoFleetBindingProjectionStore } from '@modules/agent-management/infrastructure/mongodb/mongo-fleet-binding-projection.store';
import { MongoFleetEnrollmentOperationStore } from '@modules/agent-management/infrastructure/mongodb/mongo-fleet-enrollment-operation.store';
import { SynchronizeFleetEnrollmentUseCase } from '@modules/agent-management/application/enrollment/synchronize-fleet-enrollment.use-case';
import { FinalizeAgentUnlinkUseCase } from '@modules/agent-management/application/unlink/finalize-agent-unlink.use-case';
import { PrepareAgentUnlinkUseCase } from '@modules/agent-management/application/unlink/prepare-agent-unlink.use-case';
import { Asset } from '@modules/asset-topology/domain/asset/asset';
import { reconcileAssetAgentProjection } from '@/app/commands/reconcile-asset-agent-projection';
import { resolveMongoTestConfig } from './mongodb-test-config';

async function main(): Promise<void> {
  const { uri, dbName } = resolveMongoTestConfig();
  const isolatedDb = `${dbName.replace(/_test$/, '')}_${randomUUID().slice(0, 8)}_test`;
  const connection: Connection = await createConnection(uri, {
    dbName: isolatedDb,
  }).asPromise();

  try {
    const assetModel = connection.model(ASSET_MODEL, AssetSchema);
    const typeModel = connection.model(ASSET_TYPE_MODEL, AssetTypeSchema);
    const modelModel = connection.model(ASSET_MODEL_MODEL, AssetModelSchema);
    const outboxModel = connection.model(OUTBOX_ENTRY_MODEL, OutboxEntrySchema);

    await Promise.all([
      assetModel.init(),
      typeModel.init(),
      modelModel.init(),
      outboxModel.init(),
    ]);

    await FLEET_ENROLLMENT_OPERATION_MIGRATION.up(connection);
    await FLEET_BINDING_PROJECTION_MIGRATION.up(connection);
    await FLEET_BINDING_GENERATION_MIGRATION.up(connection);
    await ASSET_AGENT_PROJECTION_MIGRATION.up(connection);
    await NODE_LIFECYCLE_OPERATIONS_MIGRATION.up(connection);
    await NODE_LIFECYCLE_CASCADE_STAGES_MIGRATION.up(connection);

    const unitOfWork = new MongoUnitOfWork(connection);
    const outbox = new MongoOutboxStore(outboxModel as MongoOutboxModel);
    const assetStore = new MongoAssetStore(
      assetModel as never,
      typeModel as never,
      modelModel as never,
    );
    const bindings = new MongoFleetBindingProjectionStore(connection);
    const enrollmentOps = new MongoFleetEnrollmentOperationStore(connection);
    const lifecycleOps = new MongoNodeLifecycleOperationStore(connection);
    const actor = { actorId: 'admin-1', requestId: 'req-1' };

    const assetId = randomUUID();
    await unitOfWork.run(async (context) => {
      await assetStore.save(
        Asset.register({
          id: assetId,
          name: 'Node 1',
          type: { id: 'type-node' },
        }),
        context,
      );
    });

    // 1. Atomic enrollment sync rollback when outbox fails
    const inv1 = randomUUID();
    const op1 = randomUUID();
    const agentId = randomUUID();
    const gen1 = randomUUID();
    await enrollmentOps.begin({
      operationId: op1,
      idempotencyHash: `hash-${op1}`,
      fingerprint: 'fp-1',
      actorId: actor.actorId,
      nodeId: assetId,
      createdAt: new Date(),
    });
    await unitOfWork.run((context) =>
      enrollmentOps.recordInvitation(
        {
          operationId: op1,
          invitationId: inv1,
          status: 'PENDING',
          updatedAt: new Date(),
        },
        context,
      ),
    );

    const makeSync = (
      writer: OutboxWriterPort,
      currentGen: string,
      inv: string,
    ) =>
      new SynchronizeFleetEnrollmentUseCase(
        enrollmentOps,
        {
          create: () => Promise.reject(new Error('unused')),
          cancel: () => Promise.reject(new Error('unused')),
          getByOperation: () =>
            Promise.resolve({
              invitationId: inv,
              operationId: op1,
              nodeId: assetId,
              installationId: agentId,
              fleetBindingId: currentGen,
              status: 'REDEEMED',
            }),
        },
        {
          findActiveByNode: () => Promise.resolve(null),
          findById: () =>
            Promise.resolve({
              installationId: agentId,
              nodeId: assetId,
              status: 'ACTIVE',
              fleetBindingId: currentGen,
            }),
        },
        {
          getEligibility: () =>
            Promise.resolve({
              exists: true,
              active: true,
              hasActivePlacement: true,
              lifecycleState: 'ACTIVE',
            }),
        },
        bindings,
        unitOfWork,
        writer,
        undefined,
        undefined,
        assetStore,
      );

    await assert.rejects(
      makeSync(
        {
          append: () => Promise.reject(new Error('forced outbox rollback')),
        },
        gen1,
        inv1,
      ).execute({ invitationId: inv1, actor }),
    );
    const afterRollback = await assetStore.findById(assetId);
    assert.equal(afterRollback?.agentId, null);

    // 2. Commit Gen-1 and compare-generation re-enrollment guard
    await makeSync(outbox, gen1, inv1).execute({ invitationId: inv1, actor });
    const afterGen1 = await assetStore.findById(assetId);
    assert.equal(afterGen1?.agentId, agentId);

    const prepare = new PrepareAgentUnlinkUseCase(
      bindings,
      enrollmentOps,
      unitOfWork,
    );
    const finalize = new FinalizeAgentUnlinkUseCase(
      bindings,
      enrollmentOps,
      unitOfWork,
      outbox,
      assetStore,
    );
    const preparedGen1 = await prepare.execute({
      bindingId: `fleet:${inv1}`,
      nodeId: assetId,
      operationId: randomUUID(),
    });
    await finalize.execute({
      prepared: preparedGen1,
      actor,
      occurredAt: new Date(),
    });
    const afterUnlink1 = await assetStore.findById(assetId);
    assert.equal(afterUnlink1?.agentId, null);

    // Re-enroll same agentId under Gen-2, then replay stale Gen-1 clearActiveAgent
    const gen2 = randomUUID();
    await unitOfWork.run(async (context) => {
      await assetStore.setActiveAgent(
        { assetId, agentId, bindingGeneration: gen2 },
        context,
      );
      await assetStore.clearActiveAgent(
        { assetId, agentId, bindingGeneration: gen1 },
        context,
      );
    });
    const afterStaleClear = await assetStore.findById(assetId);
    assert.equal(afterStaleClear?.agentId, agentId);

    // 3. Reconciler detects and clears orphaned projection without active binding
    const dryRun = await reconcileAssetAgentProjection(connection, {
      apply: false,
    });
    assert.equal(dryRun.clearedOrphanedAssets, 1);
    const applied = await reconcileAssetAgentProjection(connection, {
      apply: true,
    });
    assert.equal(applied.clearedOrphanedAssets, 1);
    assert.equal((await assetStore.findById(assetId))?.agentId, null);

    // 4. Pending cascade unique index blocks concurrent PENDING_CASCADE / RECONCILE_HOLD
    const cascadeOpId = randomUUID();
    await lifecycleOps.begin({
      operationId: cascadeOpId,
      nodeId: assetId,
      action: 'PURGE',
      actor: { type: 'user', id: actor.actorId },
      idempotencyHash: null,
      fingerprint: 'fp-cascade',
      initialStage: 'PENDING_CASCADE',
      cascadeTarget: {
        bindingId: `fleet:${inv1}`,
        invitationId: inv1,
        installationId: agentId,
        fleetBindingId: gen2,
      },
      now: new Date(),
    });
    await lifecycleOps.markReconcileHold(
      cascadeOpId,
      'FLEET_UNLINK_UNCERTAIN',
      new Date(),
    );
    await assert.rejects(
      lifecycleOps.begin({
        operationId: randomUUID(),
        nodeId: assetId,
        action: 'RETIRE',
        actor: { type: 'user', id: actor.actorId },
        idempotencyHash: null,
        fingerprint: 'fp-retire',
        now: new Date(),
      }),
      NodeLifecycleConflictError,
    );

    console.log(
      'PASS: Asset.agentId tx atomicity, compare-generation guard, reconciler, and cascade index',
    );
  } finally {
    await connection.dropDatabase();
    await connection.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

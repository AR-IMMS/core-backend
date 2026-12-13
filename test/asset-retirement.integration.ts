import assert from 'node:assert/strict';
import { createConnection } from 'mongoose';
import { RetireAssetUseCase } from '@modules/asset-topology/application/assets/retire-asset.use-case';
import { AssetRetirementConflictError } from '@modules/asset-topology/application/assets/asset-retirement.errors';
import { ASSET_PLACEMENT_MIGRATION } from '@modules/asset-topology/infrastructure/mongodb/migrations/asset-placement.migration';
import { ASSET_AGENT_PROJECTION_MIGRATION } from '@modules/asset-topology/infrastructure/mongodb/migrations/asset-agent-projection.migration';
import {
  AssetSchema,
  ASSET_MODEL,
} from '@modules/asset-topology/infrastructure/mongodb/asset.schema';
import { MongoAssetStore } from '@modules/asset-topology/infrastructure/mongodb/mongo-asset.store';
import { MongoAssetPlacementStore } from '@modules/asset-topology/infrastructure/mongodb/mongo-asset-placement.store';
import {
  AssetLocationSchema,
  ASSET_TOPOLOGY_ASSET_LOCATION_MODEL,
} from '@modules/asset-topology/infrastructure/mongodb/asset-placement.schema';
import { MongoFleetBindingProjectionStore } from '@modules/agent-management/infrastructure/mongodb/mongo-fleet-binding-projection.store';
import { FLEET_BINDING_PROJECTION_MIGRATION } from '@modules/agent-management/infrastructure/mongodb/migrations/fleet-binding-projection.migration';
import { FLEET_BINDING_GENERATION_MIGRATION } from '@modules/agent-management/infrastructure/mongodb/migrations/fleet-binding-generation.migration';
import { UnlinkAgentBindingUseCase } from '@modules/agent-management/application/unlink/unlink-agent-binding.use-case';
import { FLEET_AGENT_REVOKED_EVENT_TYPE } from '@modules/agent-management/contracts';
import { MongoOutboxStore } from '@platform/events/infrastructure/mongodb/mongo-outbox.store';
import type { MongoOutboxModel } from '@platform/events/infrastructure/mongodb/mongo-outbox.store';
import { MongoUnitOfWork } from '@platform/events/infrastructure/mongodb/mongo-unit-of-work';
import {
  OUTBOX_ENTRY_MODEL,
  OutboxEntrySchema,
} from '@platform/events/infrastructure/mongodb/outbox.schema';
import type { OutboxWriterPort } from '@platform/events';
import { resolveMongoTestConfig } from './mongodb-test-config';

const assetId = 'asset-retirement-integration';
const actor = {
  type: 'user',
  id: 'admin-1',
  context: { request_id: 'req-retire-1' },
} as const;

async function main(): Promise<void> {
  const { uri, dbName } = resolveMongoTestConfig();
  const connection = await createConnection(uri, {
    dbName,
    serverSelectionTimeoutMS: 5_000,
  }).asPromise();

  try {
    if (!connection.db)
      throw new Error('MongoDB connection has no selected database');
    const assets = connection.model(ASSET_MODEL, AssetSchema);
    const locations = connection.model(
      ASSET_TOPOLOGY_ASSET_LOCATION_MODEL,
      AssetLocationSchema,
    );
    const outboxModel = connection.model(OUTBOX_ENTRY_MODEL, OutboxEntrySchema);
    const assetStore = new MongoAssetStore(
      assets as never,
      {} as never,
      {} as never,
    );
    const placementStore = new MongoAssetPlacementStore(locations as never);
    const fleetBindings = new MongoFleetBindingProjectionStore(connection);
    const unitOfWork = new MongoUnitOfWork(connection);
    const outbox = new MongoOutboxStore(
      outboxModel as unknown as MongoOutboxModel,
    );

    const insertActiveBinding = async () => {
      await connection
        .db!.collection('agent_management_fleet_bindings')
        .insertOne({
          bindingId: 'fleet:invitation-1',
          invitationId: 'invitation-1',
          installationId: 'agent-1',
          fleetBindingId: 'gen-1',
          nodeId: assetId,
          status: 'active',
          source: 'fleet',
          createdAt: new Date(),
        });
    };

    const reset = async (): Promise<void> => {
      await connection.dropDatabase();
      await Promise.all([assets.init(), locations.init(), outboxModel.init()]);
      await ASSET_PLACEMENT_MIGRATION.up(connection);
      await ASSET_AGENT_PROJECTION_MIGRATION.up(connection);
      await FLEET_BINDING_PROJECTION_MIGRATION.up(connection);
      await FLEET_BINDING_GENERATION_MIGRATION.up(connection);
      await assets.create({
        id: assetId,
        name: 'Node 01',
        assetTypeId: 'type-node',
        lifecycleState: 'ACTIVE',
        agentId: 'agent-1',
        agentBindingGeneration: 'gen-1',
        auditSequence: 0,
      });
      await insertActiveBinding();
    };

    const buildUseCase = (writer: OutboxWriterPort) => {
      const unlink = new UnlinkAgentBindingUseCase(
        fleetBindings,
        unitOfWork,
        writer,
        undefined,
        undefined,
        assetStore,
      );
      return new RetireAssetUseCase(
        assetStore,
        placementStore,
        unitOfWork,
        writer,
        undefined,
        undefined,
        unlink,
      );
    };

    // 1. Retiring an Asset with an active binding atomically retires asset, revokes binding,
    //    clears asset.agentId, and writes FleetAgentRevokedFact + retired audit fact to outbox.
    await reset();
    await buildUseCase(outbox).execute(assetId, actor);

    const retiredAsset = await assets.findOne({ id: assetId }).lean().exec();
    assert.equal(retiredAsset?.lifecycleState, 'RETIRED');
    assert.equal(retiredAsset?.agentId ?? null, null);

    const bindingDoc = await connection.db
      .collection('agent_management_fleet_bindings')
      .findOne({ bindingId: 'fleet:invitation-1' });
    assert.equal(bindingDoc?.status, 'revoked');

    const outboxDocs = await outboxModel.find({}).lean().exec();
    assert.ok(
      outboxDocs.some(
        (doc) =>
          doc.fact.event_type === FLEET_AGENT_REVOKED_EVENT_TYPE &&
          (doc.fact.payload as { reason?: string; agent_id?: string })
            .reason === 'ASSET_RETIRED' &&
          (doc.fact.payload as { agent_id?: string }).agent_id === 'agent-1',
      ),
    );
    assert.ok(
      outboxDocs.some(
        (doc) =>
          (doc.fact.payload as { action?: string }).action ===
          'asset_topology.asset.retired',
      ),
    );

    // 2. Active placement still blocks retirement before touching binding or asset.
    await reset();
    await connection.db.collection('asset_topology_asset_locations').insertOne({
      id: 'place-1',
      assetId,
      rackId: 'rack-1',
      uPosition: 1,
      validFrom: new Date(),
    });
    await assert.rejects(
      buildUseCase(outbox).execute(assetId, actor),
      AssetRetirementConflictError,
    );
    assert.equal(
      await assets.countDocuments({ id: assetId, lifecycleState: 'ACTIVE' }),
      1,
    );

    // 3. Outbox failure rolls back the entire transaction (asset stays ACTIVE, binding stays active).
    await reset();
    await assert.rejects(
      buildUseCase({
        append: () => Promise.reject(new Error('outbox unavailable')),
      }).execute(assetId, actor),
      /outbox unavailable/,
    );
    assert.equal(
      await assets.countDocuments({
        id: assetId,
        lifecycleState: 'ACTIVE',
        agentId: 'agent-1',
      }),
      1,
    );
    const rolledBackBinding = await connection.db
      .collection('agent_management_fleet_bindings')
      .findOne({ bindingId: 'fleet:invitation-1' });
    assert.equal(rolledBackBinding?.status, 'active');

    process.stdout.write(
      'PASS: Asset retirement atomically revokes Fleet binding, clears agentId, and rolls back on outbox failure\n',
    );
  } finally {
    await connection.close();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

import type { MongoMigration } from '@platform/database/mongodb/migrations';
import { assetMongoCollection } from '../asset-mongo.types';

export const ASSET_AGENT_PROJECTION_MIGRATION: MongoMigration = {
  id: '20261210T000100Z_asset_agent_id_projection',
  module: 'asset-topology',
  description:
    'Add Asset.agentId projection indexes and backfill active Fleet-managed bindings',
  async up(connection) {
    const assets = assetMongoCollection(connection, 'asset_topology_assets');
    const bindings = assetMongoCollection(
      connection,
      'agent_management_fleet_bindings',
    );

    await Promise.all([
      assets.createIndex(
        { agentId: 1 },
        {
          unique: true,
          partialFilterExpression: { agentId: { $type: 'string' } },
          name: 'uq_asset_topology_asset_agent_id',
        },
      ),
      assets.createIndex(
        { agentBindingGeneration: 1 },
        {
          partialFilterExpression: {
            agentBindingGeneration: { $type: 'string' },
          },
          name: 'ix_asset_topology_asset_binding_generation',
        },
      ),
    ]);

    await assets.updateMany(
      { agentBindingRevision: { $exists: false } },
      { $set: { agentBindingRevision: 0 } },
    );

    const activeBindings = await bindings
      .find({ status: 'active', source: { $ne: 'legacy' } })
      .toArray();

    for (const binding of activeBindings) {
      const nodeId =
        typeof binding.nodeId === 'string' ? binding.nodeId : undefined;
      const installationId =
        typeof binding.installationId === 'string'
          ? binding.installationId
          : undefined;
      const fleetBindingId =
        typeof binding.fleetBindingId === 'string'
          ? binding.fleetBindingId
          : undefined;

      if (!nodeId || !installationId || !fleetBindingId) {
        const label =
          typeof binding.bindingId === 'string' ? binding.bindingId : 'unknown';
        console.warn(
          `[asset-agent-projection-migration] Skipping active binding missing generation or node identity: ${label}`,
        );
        continue;
      }

      await assets.updateOne(
        {
          id: nodeId,
          $or: [
            { agentId: { $exists: false } },
            { agentBindingGeneration: { $ne: fleetBindingId } },
          ],
        },
        {
          $set: {
            agentId: installationId,
            agentBindingGeneration: fleetBindingId,
          },
          $inc: { agentBindingRevision: 1 },
        },
      );
    }
  },
};

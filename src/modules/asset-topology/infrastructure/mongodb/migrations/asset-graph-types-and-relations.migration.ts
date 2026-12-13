import type { MongoMigration } from '@platform/database/mongodb/migrations';

/** Provisions PDU & Cooling Asset Types plus indexes for Workloads and Asset Graph relations. */
export const ASSET_GRAPH_TYPES_AND_RELATIONS_MIGRATION: MongoMigration = {
  id: '20261212T010000Z_asset_topology_sre_graph_foundation',
  module: 'asset-topology',
  description:
    'Register PDU/Cooling asset types and create indexes for Asset Graph workloads and relations',
  async up(connection) {
    const database = connection.db;
    if (!database) {
      throw new Error('MongoDB connection has no active database.');
    }

    const types = database.collection('asset_topology_asset_types');
    const workloads = database.collection('asset_topology_workloads');
    const relations = database.collection('asset_topology_relations');

    await Promise.all([
      types.updateOne(
        { id: 'type-pdu' },
        { $setOnInsert: { id: 'type-pdu', name: 'PDU' } },
        { upsert: true },
      ),
      types.updateOne(
        { id: 'type-cooling' },
        { $setOnInsert: { id: 'type-cooling', name: 'Cooling' } },
        { upsert: true },
      ),
      workloads.createIndex(
        { id: 1 },
        { unique: true, name: 'uq_asset_topology_workload_id' },
      ),
      workloads.createIndex(
        { serviceName: 1 },
        { name: 'idx_asset_topology_workload_service' },
      ),
      workloads.createIndex(
        { containerName: 1 },
        { sparse: true, name: 'idx_asset_topology_workload_container' },
      ),
      relations.createIndex(
        { id: 1 },
        { unique: true, name: 'uq_asset_topology_relation_id' },
      ),
      relations.createIndex(
        { srcRef: 1, dstRef: 1, kind: 1 },
        { unique: true, name: 'uq_asset_topology_relation_triple' },
      ),
      relations.createIndex(
        { idempotencyKey: 1 },
        {
          unique: true,
          sparse: true,
          name: 'uq_asset_topology_relation_idempotency',
        },
      ),
    ]);
  },
};

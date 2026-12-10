import type { MongoMigration } from '@platform/database/mongodb/migrations';
import { assetMongoCollection } from '../asset-mongo.types';

const PENDING_INDEX_NAME = 'uq_asset_topology_pending_lifecycle_node';

export const NODE_LIFECYCLE_CASCADE_STAGES_MIGRATION: MongoMigration = {
  id: '20261210T000200Z_node_lifecycle_cascade_stages',
  module: 'asset-topology',
  description:
    'Include PENDING_CASCADE and RECONCILE_HOLD in pending node lifecycle unique index',
  async up(connection) {
    const operations = assetMongoCollection(
      connection,
      'asset_topology_node_lifecycle_operations',
    );
    try {
      await operations.dropIndex(PENDING_INDEX_NAME);
    } catch (error) {
      if (!isIndexNotFound(error)) throw error;
    }
    await operations.createIndex(
      { nodeId: 1 },
      {
        unique: true,
        partialFilterExpression: {
          stage: {
            $in: [
              'GATE_CLOSE_PENDING',
              'PENDING_CASCADE',
              'RECONCILE_HOLD',
              'CORE_CHANGE_PENDING',
              'COMMIT_PENDING_GATE_FINALIZE',
              'ABORT_PENDING_GATE_RESTORE',
            ],
          },
        },
        name: PENDING_INDEX_NAME,
      },
    );
  },
};

function isIndexNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 27
  );
}

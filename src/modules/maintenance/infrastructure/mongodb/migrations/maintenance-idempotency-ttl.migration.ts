import type { MongoMigration } from '@platform/database/mongodb/migrations';

/** Creates unique key and 24h TTL indexes for Maintenance idempotency records. */
export const MAINTENANCE_IDEMPOTENCY_TTL_MIGRATION: MongoMigration = {
  id: '20261221T060000Z_maintenance_idempotency_ttl',
  module: 'maintenance',
  description:
    'Create unique key and 24h TTL index on maintenance_idempotency.createdAt',
  async up(connection) {
    const database = connection.db;
    if (!database) {
      throw new Error('MongoDB connection has no active database.');
    }

    const idempotency = database.collection('maintenance_idempotency');
    await Promise.all([
      idempotency.createIndex(
        { key: 1 },
        { unique: true, name: 'uq_maintenance_idempotency_key' },
      ),
      idempotency.createIndex(
        { createdAt: 1 },
        {
          expireAfterSeconds: 24 * 60 * 60,
          name: 'ttl_maintenance_idempotency_created_at',
        },
      ),
    ]);
  },
};

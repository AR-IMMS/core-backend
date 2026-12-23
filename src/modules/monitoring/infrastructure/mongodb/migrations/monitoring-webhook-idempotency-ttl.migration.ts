import type { MongoMigration } from '@platform/database/mongodb/migrations';

const IDEMPOTENCY_TTL_SECONDS = 86_400;

/** Creates a 24-hour TTL index on monitoring_webhook_idempotency.createdAt to prevent unbounded growth. */
export const MONITORING_WEBHOOK_IDEMPOTENCY_TTL_MIGRATION: MongoMigration = {
  id: '20261220T080000Z_monitoring_webhook_idempotency_ttl',
  module: 'monitoring',
  description:
    'Create 24h TTL index on monitoring_webhook_idempotency.createdAt',
  async up(connection) {
    const database = connection.db;
    if (!database) {
      throw new Error('MongoDB connection has no active database.');
    }

    await database.collection('monitoring_webhook_idempotency').createIndex(
      { createdAt: 1 },
      {
        expireAfterSeconds: IDEMPOTENCY_TTL_SECONDS,
        name: 'ttl_monitoring_webhook_idempotency_created_at',
      },
    );
  },
};

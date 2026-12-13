import type { MongoMigration } from '@platform/database/mongodb/migrations';

/** Creates indexes for normalized monitoring alerts and webhook idempotency records. */
export const MONITORING_ALERTS_MIGRATION: MongoMigration = {
  id: '20261212T020000Z_monitoring_alerts_foundation',
  module: 'monitoring',
  description:
    'Create indexes for monitoring_alerts and monitoring_webhook_idempotency',
  async up(connection) {
    const database = connection.db;
    if (!database) {
      throw new Error('MongoDB connection has no active database.');
    }

    const alerts = database.collection('monitoring_alerts');
    const idempotency = database.collection('monitoring_webhook_idempotency');

    await Promise.all([
      alerts.createIndex(
        { alertId: 1 },
        { unique: true, name: 'uq_monitoring_alert_id' },
      ),
      alerts.createIndex(
        { fingerprint: 1, status: 1, startsAt: -1 },
        { name: 'idx_monitoring_alert_fp_status_starts' },
      ),
      alerts.createIndex(
        { status: 1, linkStatus: 1, assetRef: 1, alertId: 1 },
        { name: 'idx_monitoring_alert_filters' },
      ),
      alerts.createIndex(
        { incidentId: 1, alertId: 1 },
        { sparse: true, name: 'idx_monitoring_alert_incident' },
      ),
      idempotency.createIndex(
        { key: 1 },
        { unique: true, name: 'uq_monitoring_webhook_idempotency_key' },
      ),
    ]);
  },
};

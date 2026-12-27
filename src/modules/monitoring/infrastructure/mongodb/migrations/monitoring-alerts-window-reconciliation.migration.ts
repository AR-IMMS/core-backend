import type { MongoMigration } from '@platform/database/mongodb/migrations';

/** Adds index for fast post-window reconciliation of firing suppressed alerts. */
export const MONITORING_ALERTS_WINDOW_RECONCILIATION_MIGRATION: MongoMigration =
  {
    id: '20261227T020000Z_monitoring_alerts_window_reconciliation',
    module: 'monitoring',
    description:
      'Create index on suppressedByWindowId and status for post-window alert reconciliation',
    async up(connection) {
      const database = connection.db;
      if (!database) {
        throw new Error('MongoDB connection has no active database.');
      }

      const alerts = database.collection('monitoring_alerts');

      await alerts.createIndex(
        { suppressedByWindowId: 1, status: 1, alertId: 1 },
        { name: 'idx_monitoring_alert_window_firing' },
      );
    },
  };

import type { MongoMigration } from '@platform/database/mongodb/migrations';

/** Adds query, location, and suppression-audit indexes for monitoring_alerts. */
export const MONITORING_ALERTS_QUERY_AND_SUPPRESSION_MIGRATION: MongoMigration =
  {
    id: '20261227T010000Z_monitoring_alerts_query_and_suppression',
    module: 'monitoring',
    description:
      'Create indexes for suppressionState, location scope (siteId/roomId/rackId), and severityRank sorting on monitoring_alerts',
    async up(connection) {
      const database = connection.db;
      if (!database) {
        throw new Error('MongoDB connection has no active database.');
      }

      const alerts = database.collection('monitoring_alerts');

      await Promise.all([
        alerts.createIndex(
          { suppressionState: 1, lastSeenAt: -1, alertId: -1 },
          { name: 'idx_monitoring_alert_suppression_last_seen' },
        ),
        alerts.createIndex(
          { siteId: 1, roomId: 1, rackId: 1, startsAt: -1, alertId: -1 },
          { name: 'idx_monitoring_alert_location_starts' },
        ),
        alerts.createIndex(
          { severityRank: -1, lastSeenAt: -1, alertId: -1 },
          { name: 'idx_monitoring_alert_severity_last_seen' },
        ),
      ]);
    },
  };

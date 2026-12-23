import type { MongoMigration } from '@platform/database/mongodb/migrations';

/** Creates indexes for Ticket-driven Maintenance Activities. */
export const MAINTENANCE_ACTIVITIES_INDEXES_MIGRATION: MongoMigration = {
  id: '20261221T010000Z_maintenance_activities_indexes',
  module: 'maintenance',
  description:
    'Create unique and query indexes for maintenance_activities collection',
  async up(connection) {
    const database = connection.db;
    if (!database) {
      throw new Error('MongoDB connection has no active database.');
    }

    const activities = database.collection('maintenance_activities');
    await Promise.all([
      activities.createIndex(
        { activityId: 1 },
        { unique: true, name: 'uq_maintenance_activity_id' },
      ),
      activities.createIndex(
        { ticketId: 1, activityId: 1 },
        { name: 'idx_maintenance_ticket' },
      ),
      activities.createIndex(
        { incidentId: 1, activityId: 1 },
        { name: 'idx_maintenance_incident' },
      ),
      activities.createIndex(
        { status: 1, requiresAssetLock: 1, assetIds: 1 },
        { name: 'idx_maintenance_asset_lock' },
      ),
    ]);
  },
};

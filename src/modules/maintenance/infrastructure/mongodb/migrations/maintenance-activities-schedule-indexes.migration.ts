import type { MongoMigration } from '@platform/database/mongodb/migrations';

/** Creates schedule and maintenance-window query indexes on maintenance_activities. */
export const MAINTENANCE_ACTIVITIES_SCHEDULE_INDEXES_MIGRATION: MongoMigration =
  {
    id: '20261227T020000Z_maintenance_activities_schedule_indexes',
    module: 'maintenance',
    description:
      'Create scheduleId/occurrenceId and maintenanceWindowId indexes for maintenance_activities',
    async up(connection) {
      const database = connection.db;
      if (!database) {
        throw new Error('MongoDB connection has no active database.');
      }

      const activities = database.collection('maintenance_activities');
      await Promise.all([
        activities.createIndex(
          { scheduleId: 1, occurrenceId: 1 },
          { name: 'idx_maintenance_schedule_occurrence' },
        ),
        activities.createIndex(
          { maintenanceWindowId: 1, activityId: 1 },
          { name: 'idx_maintenance_window' },
        ),
      ]);
    },
  };

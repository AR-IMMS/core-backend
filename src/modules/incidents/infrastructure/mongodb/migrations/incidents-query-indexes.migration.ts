import type { MongoMigration } from '@platform/database/mongodb/migrations';

/** Adds query, location, and sort indexes for incidents. */
export const INCIDENTS_QUERY_INDEXES_MIGRATION: MongoMigration = {
  id: '20261227T010000Z_incidents_query_indexes',
  module: 'incidents',
  description:
    'Create indexes for siteId/roomId/rackId, severityRank, and updatedAt sorting on incidents',
  async up(connection) {
    const database = connection.db;
    if (!database) {
      throw new Error('MongoDB connection has no active database.');
    }

    const incidents = database.collection('incidents');

    await Promise.all([
      incidents.createIndex(
        { siteId: 1, roomId: 1, rackId: 1, openedAt: -1, incidentId: -1 },
        { name: 'idx_incident_location_opened' },
      ),
      incidents.createIndex(
        { status: 1, severityRank: -1, openedAt: -1, incidentId: -1 },
        { name: 'idx_incident_status_severity_opened' },
      ),
      incidents.createIndex(
        { updatedAt: -1, incidentId: -1 },
        { name: 'idx_incident_updated_at' },
      ),
    ]);
  },
};

import type { MongoMigration } from '@platform/database/mongodb/migrations';

/** Adds secondary query indexes for listWindows (scope) and listProposals (incidentId). */
export const SCHEDULING_QUERY_INDEXES_MIGRATION: MongoMigration = {
  id: '20261227T040000Z_scheduling_query_indexes',
  module: 'scheduling',
  description:
    'Add secondary indexes on scheduling_maintenance_windows (scopeType/scopeIds) and scheduling_proposals (incidentId)',
  async up(connection) {
    const database = connection.db;
    if (!database) {
      throw new Error('MongoDB connection has no active database.');
    }

    await Promise.all([
      database
        .collection('scheduling_maintenance_windows')
        .createIndex(
          { scopeType: 1, scopeIds: 1, windowId: 1 },
          { name: 'idx_scheduling_window_scope' },
        ),
      database
        .collection('scheduling_proposals')
        .createIndex(
          { incidentId: 1, proposalId: 1 },
          { name: 'idx_scheduling_proposal_incident' },
        ),
    ]);
  },
};

import type { MongoMigration } from '@platform/database/mongodb/migrations';

/** Removes redundant incident:read extra grants from TECHNICIAN accounts after baseline promotion. */
export const IAM_TECHNICIAN_INCIDENT_READ_BASELINE_MIGRATION: MongoMigration = {
  id: '20261225T000000Z_iam_technician_incident_read_baseline',
  module: 'iam',
  description:
    'Remove redundant incident:read additional permission from TECHNICIAN users now that it is in the role baseline',
  async up(connection) {
    const database = connection.db;
    if (!database) {
      throw new Error('MongoDB connection has no active database.');
    }

    await database
      .collection<{ role: string; additionalPermissions: string[] }>(
        'iam_users',
      )
      .updateMany(
        { role: 'TECHNICIAN', additionalPermissions: 'incident:read' },
        { $pull: { additionalPermissions: 'incident:read' } },
      );
  },
};

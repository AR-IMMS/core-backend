import type { Connection } from 'mongoose';
import { IAM_MONGO_MIGRATIONS } from '../../../../migrations';
import { IAM_TECHNICIAN_INCIDENT_READ_BASELINE_MIGRATION } from '../technician-incident-read-baseline.migration';

describe('IAM_TECHNICIAN_INCIDENT_READ_BASELINE_MIGRATION', () => {
  it('is registered in IAM_MONGO_MIGRATIONS', () => {
    expect(IAM_MONGO_MIGRATIONS).toContain(
      IAM_TECHNICIAN_INCIDENT_READ_BASELINE_MIGRATION,
    );
  });

  it('pulls redundant incident:read grants from TECHNICIAN users only', async () => {
    const updateMany = jest.fn().mockResolvedValue({ modifiedCount: 1 });
    const database = {
      collection: jest.fn().mockReturnValue({ updateMany }),
    };
    const connection = { db: database } as unknown as Connection;

    await IAM_TECHNICIAN_INCIDENT_READ_BASELINE_MIGRATION.up(connection);

    expect(database.collection).toHaveBeenCalledWith('iam_users');
    expect(updateMany).toHaveBeenCalledWith(
      { role: 'TECHNICIAN', additionalPermissions: 'incident:read' },
      { $pull: { additionalPermissions: 'incident:read' } },
    );
  });

  it('throws when the connection has no active database', async () => {
    const connection = { db: undefined } as unknown as Connection;
    await expect(
      IAM_TECHNICIAN_INCIDENT_READ_BASELINE_MIGRATION.up(connection),
    ).rejects.toThrow('MongoDB connection has no active database.');
  });
});

import { FLEET_AUDIT_PRODUCER } from '@modules/agent-management/contracts';
import type { MongoMigration } from '@platform/database/mongodb/migrations';
import { AUDIT_RECORD_COLLECTION } from '../audit-record.schema';

/** Support bounded reverse-time lookups across all G01–G07 Fleet audit actions. */
export const AUDIT_FLEET_EVENTS_INDEX_MIGRATION: MongoMigration = {
  id: '20261209T000000Z_audit_fleet_events_index',
  module: 'audit',
  description:
    'Index Fleet agent-management audit records for /api/v1/fleet audit queries',
  async up(connection) {
    await connection.collection(AUDIT_RECORD_COLLECTION).createIndex(
      { 'changes.after': 1, occurredAt: -1, eventId: -1 },
      {
        name: 'ix_audit_record_fleet_events_time',
        partialFilterExpression: {
          producer: FLEET_AUDIT_PRODUCER,
        },
      },
    );
  },
};

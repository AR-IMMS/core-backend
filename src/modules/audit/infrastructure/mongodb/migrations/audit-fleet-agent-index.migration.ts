import { FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR } from '@modules/agent-management/contracts';
import type { MongoMigration } from '@platform/database/mongodb/migrations';
import { AUDIT_RECORD_COLLECTION } from '../audit-record.schema';

/** Support bounded reverse-time lookups for completed Fleet agent lifecycle facts. */
export const AUDIT_FLEET_AGENT_INDEX_MIGRATION: MongoMigration = {
  id: '20261208T000000Z_audit_fleet_agent_index',
  module: 'audit',
  description: 'Index Fleet agent lifecycle audit records by changed agent_id',
  async up(connection) {
    await connection.collection(AUDIT_RECORD_COLLECTION).createIndex(
      { 'changes.after': 1, occurredAt: -1, eventId: -1 },
      {
        name: 'ix_audit_record_fleet_agent_time',
        partialFilterExpression: {
          producer: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.producer,
          'resource.type': FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.resourceType,
        },
      },
    );
  },
};

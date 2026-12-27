import type { MongoMigration } from '@platform/database/mongodb/migrations';

/** Creates unique, overlap, and TTL indexes for SchedulingModule collections. */
export const SCHEDULING_INDEXES_MIGRATION: MongoMigration = {
  id: '20261227T030000Z_scheduling_indexes',
  module: 'scheduling',
  description:
    'Create indexes for scheduling_policies, change_freezes, maintenance_windows, pm_schedules, pm_occurrences, proposals, and idempotency',
  async up(connection) {
    const database = connection.db;
    if (!database) {
      throw new Error('MongoDB connection has no active database.');
    }

    await Promise.all([
      database
        .collection('scheduling_policies')
        .createIndex(
          { policyId: 1 },
          { unique: true, name: 'uq_scheduling_policy_id' },
        ),
      database
        .collection('scheduling_change_freezes')
        .createIndex(
          { freezeId: 1 },
          { unique: true, name: 'uq_scheduling_freeze_id' },
        ),
      database
        .collection('scheduling_change_freezes')
        .createIndex(
          { status: 1, startsAtUtc: 1, endsAtUtc: 1 },
          { name: 'idx_scheduling_freeze_overlap' },
        ),
      database
        .collection('scheduling_maintenance_windows')
        .createIndex(
          { windowId: 1 },
          { unique: true, name: 'uq_scheduling_window_id' },
        ),
      database
        .collection('scheduling_maintenance_windows')
        .createIndex(
          { status: 1, startsAtUtc: 1, endsAtUtc: 1 },
          { name: 'idx_scheduling_window_overlap' },
        ),
      database
        .collection('scheduling_maintenance_windows')
        .createIndex(
          { status: 1, resolvedAssetRefs: 1 },
          { name: 'idx_scheduling_window_assets' },
        ),
      database
        .collection('scheduling_pm_schedules')
        .createIndex(
          { scheduleId: 1 },
          { unique: true, name: 'uq_scheduling_pm_schedule_id' },
        ),
      database
        .collection('scheduling_pm_occurrences')
        .createIndex(
          { occurrenceId: 1 },
          { unique: true, name: 'uq_scheduling_pm_occurrence_id' },
        ),
      database
        .collection('scheduling_pm_occurrences')
        .createIndex(
          { scheduleId: 1, occurrenceKey: 1 },
          { unique: true, name: 'uq_scheduling_pm_occurrence_key' },
        ),
      database
        .collection('scheduling_proposals')
        .createIndex(
          { proposalId: 1 },
          { unique: true, name: 'uq_scheduling_proposal_id' },
        ),
      database
        .collection('scheduling_proposals')
        .createIndex(
          { status: 1, triggerSource: 1, proposalId: 1 },
          { name: 'idx_scheduling_proposal_query' },
        ),
      database
        .collection('scheduling_idempotency')
        .createIndex(
          { key: 1, operation: 1 },
          { unique: true, name: 'uq_scheduling_idempotency_key_op' },
        ),
      database.collection('scheduling_idempotency').createIndex(
        { createdAt: 1 },
        {
          expireAfterSeconds: 86_400,
          name: 'ttl_scheduling_idempotency_24h',
        },
      ),
    ]);
  },
};

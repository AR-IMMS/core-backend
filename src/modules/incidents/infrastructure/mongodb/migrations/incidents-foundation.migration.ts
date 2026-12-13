import type { MongoMigration } from '@platform/database/mongodb/migrations';

/** Creates indexes for Incidents, Ticket Drafts, SSE Events, and Idempotency records. */
export const INCIDENTS_FOUNDATION_MIGRATION: MongoMigration = {
  id: '20261212T030000Z_incidents_foundation',
  module: 'incidents',
  description:
    'Create indexes for incidents, incident_ticket_drafts, incident_events, and incident_idempotency',
  async up(connection) {
    const database = connection.db;
    if (!database) {
      throw new Error('MongoDB connection has no active database.');
    }

    const incidents = database.collection('incidents');
    const drafts = database.collection('incident_ticket_drafts');
    const events = database.collection('incident_events');
    const idempotency = database.collection('incident_idempotency');

    await Promise.all([
      incidents.createIndex(
        { incidentId: 1 },
        { unique: true, name: 'uq_incident_id' },
      ),
      incidents.createIndex(
        { status: 1, lastAlertAt: -1 },
        { name: 'idx_incident_active_window' },
      ),
      incidents.createIndex(
        { 'alerts.fingerprint': 1, status: 1 },
        { name: 'idx_incident_alert_fingerprint' },
      ),
      incidents.createIndex(
        { status: 1, severity: 1, siteId: 1, incidentId: 1 },
        { name: 'idx_incident_filters' },
      ),
      incidents.createIndex(
        { assetRefs: 1, incidentId: 1 },
        { name: 'idx_incident_asset_refs' },
      ),
      drafts.createIndex(
        { draftId: 1, revision: 1 },
        { unique: true, name: 'uq_incident_ticket_draft_rev' },
      ),
      drafts.createIndex(
        { incidentId: 1, createdAt: -1 },
        { name: 'idx_incident_ticket_draft_incident' },
      ),
      events.createIndex(
        { seq: 1 },
        { unique: true, name: 'uq_incident_event_seq' },
      ),
      events.createIndex(
        { incidentId: 1, seq: -1 },
        { name: 'idx_incident_events_by_incident' },
      ),
      idempotency.createIndex(
        { key: 1 },
        { unique: true, name: 'uq_incident_idempotency_key' },
      ),
    ]);
  },
};

import type {
  IncidentLinkedAlert,
  IncidentRecord,
  IncidentTicketDraftRecord,
} from '../domain/incident';

export function serializeIncidentSummary(incident: IncidentRecord) {
  return {
    incident_id: incident.incidentId,
    title: incident.title,
    status: incident.status,
    severity: incident.severity,
    derived_severity: incident.derivedSeverity,
    site_id: incident.siteId,
    room_id: incident.roomId,
    rack_id: incident.rackId ?? null,
    root_asset_ref: incident.rootAssetRef,
    asset_refs: incident.assetRefs,
    alert_count: incident.alerts.length,
    recovery_observed: incident.recoveryObserved,
    ticket_id: incident.ticketId,
    opened_at: incident.openedAt.toISOString(),
    updated_at: incident.updatedAt.toISOString(),
  };
}

export function serializeIncidentDetail(
  incident: IncidentRecord,
  blastRadiusAssetRefs: readonly string[],
) {
  return {
    ...serializeIncidentSummary(incident),
    severity_overridden: incident.severityOverridden,
    dismiss_reason: incident.dismissReason,
    resolution_summary: incident.resolutionSummary,
    closure_note: incident.closureNote,
    last_alert_at: incident.lastAlertAt.toISOString(),
    alerts: incident.alerts.map((alert) =>
      serializeLinkedAlert(alert, incident.incidentId),
    ),
    blast_radius_asset_refs: blastRadiusAssetRefs,
    investigations: incident.investigations,
    investigation_runs: incident.investigationRuns.map((run) => ({
      investigation_id: run.investigationId,
      status: run.status,
      requested_at: run.requestedAt,
      completed_at: run.completedAt,
      failure_code: run.failureCode,
    })),
    maintenance_activity_ids: incident.maintenanceActivityIds,
  };
}

export function serializeTicketDraft(draft: IncidentTicketDraftRecord) {
  return {
    draft_id: draft.draftId,
    revision: draft.revision,
    incident_id: draft.incidentId,
    title: draft.title,
    description: draft.description,
    asset_ids: draft.assetIds,
    created_at: draft.createdAt.toISOString(),
  };
}

function serializeLinkedAlert(alert: IncidentLinkedAlert, incidentId: string) {
  return {
    alert_id: alert.alertId,
    fingerprint: alert.fingerprint,
    rule_uid: alert.ruleUid,
    signal_class: alert.signalClass,
    asset_ref: alert.assetRef,
    link_status: alert.linkStatus,
    incident_id: incidentId,
    severity: alert.severity,
    status: alert.status,
    starts_at: alert.startsAt.toISOString(),
    ends_at: alert.endsAt ? alert.endsAt.toISOString() : null,
    last_seen_at: alert.lastSeenAt.toISOString(),
    occurrence_count: alert.occurrenceCount,
    labels: alert.labels,
  };
}

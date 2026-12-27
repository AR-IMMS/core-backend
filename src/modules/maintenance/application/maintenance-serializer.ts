import type {
  MaintenanceActivityRecord,
  MaintenanceStepRecord,
} from '../domain/maintenance-activity';

function serializeStep(step: MaintenanceStepRecord) {
  return {
    step_id: step.stepId,
    title: step.title,
    runbook_ref: step.runbookRef,
    status: step.status,
    note: step.note,
    recorded_by: step.recordedBy,
    recorded_at: step.recordedAt ? step.recordedAt.toISOString() : null,
  };
}

/** Serializes a Maintenance Activity aggregate for REST API responses. */
export function serializeMaintenanceActivity(
  activity: MaintenanceActivityRecord,
) {
  return {
    activity_id: activity.activityId,
    ticket_id: activity.ticketId,
    incident_id: activity.incidentId,
    title: activity.title,
    description: activity.description,
    status: activity.status,
    asset_ids: activity.assetIds,
    requires_asset_lock: activity.requiresAssetLock,
    steps: activity.steps.map(serializeStep),
    outcome: activity.outcome,
    outcome_note: activity.outcomeNote,
    abort_reason: activity.abortReason,
    cancel_reason: activity.cancelReason,
    assigned_to: activity.assignedTo,
    schedule_id: activity.scheduleId,
    occurrence_id: activity.occurrenceId,
    maintenance_window_id: activity.maintenanceWindowId,
    scheduled_start_at_utc: activity.scheduledStartAtUtc
      ? activity.scheduledStartAtUtc.toISOString()
      : null,
    scheduled_end_at_utc: activity.scheduledEndAtUtc
      ? activity.scheduledEndAtUtc.toISOString()
      : null,
    due_at_utc: activity.dueAtUtc ? activity.dueAtUtc.toISOString() : null,
    created_by: activity.createdBy,
    started_by: activity.startedBy,
    completed_by: activity.completedBy,
    created_at: activity.createdAt.toISOString(),
    started_at: activity.startedAt ? activity.startedAt.toISOString() : null,
    completed_at: activity.completedAt
      ? activity.completedAt.toISOString()
      : null,
    updated_at: activity.updatedAt.toISOString(),
  };
}

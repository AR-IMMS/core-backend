import type { ChangeFreezeRecord } from '../domain/change-freeze';
import type { MaintenanceWindowRecord } from '../domain/maintenance-window';
import type { PmOccurrenceRecord } from '../domain/pm-occurrence';
import type { PmScheduleRecord } from '../domain/pm-schedule';
import type { ScheduleProposalRecord } from '../domain/schedule-proposal';
import type { SchedulingPolicyRecord } from '../domain/scheduling-policy';
import type { GuardrailFinding } from '../domain/scheduling.types';

export function serializeGuardrailFinding(finding: GuardrailFinding) {
  return {
    code: finding.code,
    severity: finding.severity,
    message: finding.message,
    downstream_asset_ref: finding.downstreamAssetRef,
    conflicting_ids: [...finding.conflictingIds],
    affected_asset_refs: [...finding.affectedAssetRefs],
  };
}

export function serializeSchedulingPolicy(policy: SchedulingPolicyRecord) {
  return {
    policy_id: policy.policyId,
    timezone: policy.timezone,
    preferred_hours: policy.preferredHours.map((slot) => ({
      day_of_week: slot.dayOfWeek,
      start_hhmm: slot.startHhmm,
      end_hhmm: slot.endHhmm,
    })),
    max_concurrent_windows_per_rack: policy.maxConcurrentWindowsPerRack,
    default_lead_time_minutes: policy.defaultLeadTimeMinutes,
    proactive_scan_mode: policy.proactiveScanMode,
    proactive_scan_cron: policy.proactiveScanCron,
    updated_by: policy.updatedBy,
    updated_at_utc: policy.updatedAtUtc.toISOString(),
  };
}

export function serializeChangeFreeze(freeze: ChangeFreezeRecord) {
  return {
    freeze_id: freeze.freezeId,
    title: freeze.title,
    reason: freeze.reason,
    scope_type: freeze.scopeType,
    scope_ids: [...freeze.scopeIds],
    starts_at_utc: freeze.startsAtUtc.toISOString(),
    ends_at_utc: freeze.endsAtUtc.toISOString(),
    status: freeze.status,
    created_by: freeze.createdBy,
    cancelled_by: freeze.cancelledBy,
    cancel_reason: freeze.cancelReason,
    created_at_utc: freeze.createdAtUtc.toISOString(),
    updated_at_utc: freeze.updatedAtUtc.toISOString(),
  };
}

export function serializeMaintenanceWindow(window: MaintenanceWindowRecord) {
  return {
    window_id: window.windowId,
    title: window.title,
    reason: window.reason,
    scope_type: window.scopeType,
    scope_ids: [...window.scopeIds],
    resolved_asset_refs: [...window.resolvedAssetRefs],
    starts_at_utc: window.startsAtUtc.toISOString(),
    ends_at_utc: window.endsAtUtc.toISOString(),
    status: window.status,
    source: window.source,
    source_ref_id: window.sourceRefId,
    ticket_id: window.ticketId,
    incident_id: window.incidentId,
    guardrail_decision: window.guardrailDecision,
    override_reason: window.overrideReason,
    suppressed_alert_count: window.suppressedAlertCount,
    reconciled_alert_count: window.reconciledAlertCount,
    reconciled_at_utc: window.reconciledAtUtc
      ? window.reconciledAtUtc.toISOString()
      : null,
    created_by: window.createdBy,
    created_at_utc: window.createdAtUtc.toISOString(),
    updated_at_utc: window.updatedAtUtc.toISOString(),
  };
}

export function serializePmSchedule(schedule: PmScheduleRecord) {
  return {
    schedule_id: schedule.scheduleId,
    title: schedule.title,
    description: schedule.description,
    scope_type: schedule.scopeType,
    scope_ids: [...schedule.scopeIds],
    rrule: schedule.rrule,
    lead_time_minutes: schedule.leadTimeMinutes,
    duration_minutes: schedule.durationMinutes,
    overlap_policy: schedule.overlapPolicy,
    window_policy: schedule.windowPolicy,
    asset_lock_policy: schedule.assetLockPolicy,
    checklist_template: schedule.checklistTemplate.map((item) => ({
      step_id: item.stepId,
      title: item.title,
      runbook_ref: item.runbookRef,
    })),
    default_business_owner_user_id: schedule.defaultBusinessOwnerUserId,
    default_assignee_user_id: schedule.defaultAssigneeUserId,
    assignee_role: schedule.assigneeRole,
    priority_id: schedule.priorityId,
    status: schedule.status,
    next_run_at_utc: schedule.nextRunAtUtc
      ? schedule.nextRunAtUtc.toISOString()
      : null,
    created_by: schedule.createdBy,
    created_at_utc: schedule.createdAtUtc.toISOString(),
    updated_at_utc: schedule.updatedAtUtc.toISOString(),
  };
}

export function serializePmOccurrence(occ: PmOccurrenceRecord) {
  return {
    occurrence_id: occ.occurrenceId,
    schedule_id: occ.scheduleId,
    occurrence_key: occ.occurrenceKey,
    scheduled_start_at_utc: occ.scheduledStartAtUtc.toISOString(),
    scheduled_end_at_utc: occ.scheduledEndAtUtc.toISOString(),
    due_at_utc: occ.dueAtUtc.toISOString(),
    status: occ.status,
    ticket_id: occ.ticketId,
    activity_id: occ.activityId,
    window_id: occ.windowId,
    proposal_id: occ.proposalId,
    conflict_findings: occ.conflictFindings.map(serializeGuardrailFinding),
    updated_at_utc: occ.updatedAtUtc.toISOString(),
  };
}

export function serializeScheduleProposal(proposal: ScheduleProposalRecord) {
  return {
    proposal_id: proposal.proposalId,
    trigger_source: proposal.triggerSource,
    urgency: proposal.urgency,
    status: proposal.status,
    synthesis_mode: proposal.synthesisMode,
    fallback_reason_code: proposal.fallbackReasonCode,
    target_asset_refs: [...proposal.targetAssetRefs],
    incident_id: proposal.incidentId,
    ticket_id: proposal.ticketId,
    pm_occurrence_id: proposal.pmOccurrenceId,
    candidate_slots: proposal.candidateSlots.map((slot) => ({
      slot_index: slot.slotIndex,
      starts_at_utc: slot.startsAtUtc.toISOString(),
      ends_at_utc: slot.endsAtUtc.toISOString(),
      score: slot.score,
      blast_radius_count: slot.blastRadiusCount,
      soft_warnings: slot.softWarnings.map(serializeGuardrailFinding),
      batch_consolidated_ids: [...slot.batchConsolidatedIds],
    })),
    selected_slot_index: proposal.selectedSlotIndex,
    rationale: proposal.rationale,
    checklist_draft: proposal.checklistDraft.map((item) => ({
      step_id: item.stepId,
      title: item.title,
      runbook_ref: item.runbookRef,
    })),
    citations: proposal.citations.map((c) => ({
      source_id: c.sourceId,
      title: c.title,
      excerpt: c.excerpt,
    })),
    abstain_reason: proposal.abstainReason,
    approved_window_id: proposal.approvedWindowId,
    approved_by: proposal.approvedBy,
    rejected_reason: proposal.rejectedReason,
    expires_at_utc: proposal.expiresAtUtc
      ? proposal.expiresAtUtc.toISOString()
      : null,
    created_at_utc: proposal.createdAtUtc.toISOString(),
    updated_at_utc: proposal.updatedAtUtc.toISOString(),
  };
}

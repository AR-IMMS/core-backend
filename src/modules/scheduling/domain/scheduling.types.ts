export type SchedulingScopeType = 'SITE' | 'ROOM' | 'RACK' | 'ASSET';

export type ChangeFreezeStatus = 'ACTIVE' | 'CANCELLED';

export type MaintenanceWindowStatus =
  'SCHEDULED' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED';

export type MaintenanceWindowSource = 'MANUAL' | 'PM_SCHEDULE' | 'PROPOSAL';

export type GuardrailDecision =
  'CLEAR' | 'SOFT_WARNING_ACKNOWLEDGED' | 'HARD_BLOCK_OVERRIDDEN';

export type GuardrailSeverity = 'HARD_BLOCK' | 'SOFT_WARNING';

export type GuardrailFindingCode =
  | 'CHANGE_FREEZE_OVERLAP'
  | 'REDUNDANCY_N_PLUS_1_LOSS'
  | 'DIRECT_SCOPE_OVERLAP'
  | 'BLAST_RADIUS_OVERLAP'
  | 'RACK_CONCURRENCY_EXCEEDED'
  | 'OUTSIDE_PREFERRED_HOURS';

export type OverrideEligibility =
  'REQUIRES_OVERRIDE_PERMISSION' | 'NOT_OVERRIDABLE';

export type ProactiveScanMode = 'DISABLED' | 'SCHEDULED' | 'MANUAL_ONLY';

export type PmScheduleStatus = 'ACTIVE' | 'PAUSED' | 'ARCHIVED';

export type PmOverlapPolicy = 'SKIP_IF_PREVIOUS_OPEN' | 'ALLOW';

export type WindowPolicy = 'NONE' | 'AUTO_CREATE';

export type AssetLockPolicy = 'NONE' | 'LOCK_ON_START';

export type PmOccurrenceStatus =
  | 'SCHEDULED'
  | 'MATERIALIZED'
  | 'BLOCKED_CONFLICT'
  | 'SKIPPED_OVERLAP'
  | 'OVERDUE'
  | 'COMPLETED';

export type ProposalTriggerSource =
  'ON_DEMAND' | 'PROACTIVE_SCAN' | 'PM_CONFLICT';

export type ProposalUrgency = 'ROUTINE' | 'URGENT';

export type ProposalStatus =
  | 'GENERATING'
  | 'PROPOSED'
  | 'ABSTAINED'
  | 'APPROVED'
  | 'REJECTED'
  | 'EXPIRED'
  | 'FAILED';

export type SynthesisMode = 'LLM_RAG' | 'DETERMINISTIC_FALLBACK' | 'ABSTAINED';

export type ProposalCallbackMode = 'UPDATE_EXISTING' | 'CREATE_FROM_SCAN';

export type FallbackReasonCode =
  'LLM_NOT_CONFIGURED' | 'LLM_UNAVAILABLE' | 'LLM_INVALID_OUTPUT';

export interface PreferredHourWindow {
  readonly dayOfWeek: number;
  readonly startHhmm: string;
  readonly endHhmm: string;
}

export interface GuardrailFinding {
  readonly code: GuardrailFindingCode;
  readonly severity: GuardrailSeverity;
  readonly message: string;
  readonly downstreamAssetRef: string | null;
  readonly conflictingIds: readonly string[];
  readonly affectedAssetRefs: readonly string[];
}

export interface GuardrailOverrideInput {
  readonly acknowledgement: 'OVERRIDE';
  readonly reason: string;
}

export interface PmChecklistTemplateItem {
  readonly stepId: string | null;
  readonly title: string;
  readonly runbookRef: string | null;
}

export interface CandidateSlot {
  readonly slotIndex: number;
  readonly startsAtUtc: Date;
  readonly endsAtUtc: Date;
  readonly score: number;
  readonly blastRadiusCount: number;
  readonly softWarnings: readonly GuardrailFinding[];
  readonly batchConsolidatedIds: readonly string[];
}

export interface ProposalCitation {
  readonly sourceId: string;
  readonly title: string;
  readonly excerpt: string | null;
}

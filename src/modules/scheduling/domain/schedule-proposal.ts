import {
  SchedulingStateConflictError,
  SchedulingValidationError,
} from './scheduling.errors';
import type {
  CandidateSlot,
  FallbackReasonCode,
  PmChecklistTemplateItem,
  ProposalCitation,
  ProposalStatus,
  ProposalTriggerSource,
  ProposalUrgency,
  SynthesisMode,
} from './scheduling.types';

export interface ScheduleProposalRecord {
  readonly proposalId: string;
  readonly triggerSource: ProposalTriggerSource;
  readonly urgency: ProposalUrgency;
  readonly status: ProposalStatus;
  readonly synthesisMode: SynthesisMode;
  readonly fallbackReasonCode: FallbackReasonCode | null;
  readonly targetAssetRefs: readonly string[];
  readonly incidentId: string | null;
  readonly ticketId: number | null;
  readonly pmOccurrenceId: string | null;
  readonly candidateSlots: readonly CandidateSlot[];
  readonly selectedSlotIndex: number | null;
  readonly rationale: string | null;
  readonly checklistDraft: readonly PmChecklistTemplateItem[];
  readonly citations: readonly ProposalCitation[];
  readonly abstainReason: string | null;
  readonly approvedWindowId: string | null;
  readonly approvedBy: string | null;
  readonly rejectedReason: string | null;
  readonly expiresAtUtc: Date | null;
  readonly createdAtUtc: Date;
  readonly updatedAtUtc: Date;
  readonly auditSequence: number;
}

export function applyProposalCallback(
  proposal: ScheduleProposalRecord,
  input: {
    readonly status: 'PROPOSED' | 'ABSTAINED' | 'FAILED';
    readonly synthesisMode: SynthesisMode;
    readonly fallbackReasonCode?: FallbackReasonCode | null;
    readonly candidateSlots: readonly CandidateSlot[];
    readonly rationale: string | null;
    readonly checklistDraft: readonly PmChecklistTemplateItem[];
    readonly citations: readonly ProposalCitation[];
    readonly abstainReason: string | null;
  },
  now: Date,
): ScheduleProposalRecord {
  if (proposal.status !== 'GENERATING') {
    throw new SchedulingStateConflictError(
      `Cannot apply callback to ScheduleProposal in status ${proposal.status}`,
    );
  }
  if (input.status === 'PROPOSED' && input.candidateSlots.length === 0) {
    throw new SchedulingValidationError(
      'PROPOSED callback requires at least one candidate_slot',
    );
  }
  return {
    ...proposal,
    status: input.status,
    synthesisMode: input.synthesisMode,
    fallbackReasonCode: input.fallbackReasonCode ?? null,
    candidateSlots: [...input.candidateSlots],
    rationale: input.rationale,
    checklistDraft: [...input.checklistDraft],
    citations: [...input.citations],
    abstainReason: input.abstainReason,
    updatedAtUtc: now,
  };
}

export function createProposalFromScanCallback(input: {
  readonly proposalId: string;
  readonly triggerSource: ProposalTriggerSource;
  readonly urgency: ProposalUrgency;
  readonly targetAssetRefs: readonly string[];
  readonly status: 'PROPOSED' | 'ABSTAINED' | 'FAILED';
  readonly synthesisMode: SynthesisMode;
  readonly fallbackReasonCode?: FallbackReasonCode | null;
  readonly candidateSlots: readonly CandidateSlot[];
  readonly rationale: string | null;
  readonly checklistDraft: readonly PmChecklistTemplateItem[];
  readonly citations: readonly ProposalCitation[];
  readonly abstainReason: string | null;
  readonly expiresAtUtc: Date | null;
  readonly now: Date;
}): ScheduleProposalRecord {
  if (input.targetAssetRefs.length === 0) {
    throw new SchedulingValidationError(
      'CREATE_FROM_SCAN callback requires at least one target_asset_ref',
    );
  }
  if (input.status === 'PROPOSED' && input.candidateSlots.length === 0) {
    throw new SchedulingValidationError(
      'PROPOSED callback requires at least one candidate_slot',
    );
  }
  return {
    proposalId: input.proposalId,
    triggerSource: input.triggerSource,
    urgency: input.urgency,
    status: input.status,
    synthesisMode: input.synthesisMode,
    fallbackReasonCode: input.fallbackReasonCode ?? null,
    targetAssetRefs: [...new Set(input.targetAssetRefs)],
    incidentId: null,
    ticketId: null,
    pmOccurrenceId: null,
    candidateSlots: [...input.candidateSlots],
    selectedSlotIndex: null,
    rationale: input.rationale,
    checklistDraft: [...input.checklistDraft],
    citations: [...input.citations],
    abstainReason: input.abstainReason,
    approvedWindowId: null,
    approvedBy: null,
    rejectedReason: null,
    expiresAtUtc: input.expiresAtUtc,
    createdAtUtc: input.now,
    updatedAtUtc: input.now,
    auditSequence: 1,
  };
}

export function approveScheduleProposal(
  proposal: ScheduleProposalRecord,
  selectedSlotIndex: number,
  approvedWindowId: string,
  actorId: string,
  now: Date,
): ScheduleProposalRecord {
  if (proposal.status !== 'PROPOSED') {
    throw new SchedulingStateConflictError(
      `Cannot approve ScheduleProposal in status ${proposal.status}`,
    );
  }
  if (
    proposal.expiresAtUtc &&
    now.getTime() > proposal.expiresAtUtc.getTime()
  ) {
    throw new SchedulingStateConflictError(
      'Cannot approve an expired ScheduleProposal',
    );
  }
  const slot = proposal.candidateSlots.find(
    (s) => s.slotIndex === selectedSlotIndex,
  );
  if (!slot) {
    throw new SchedulingValidationError(
      `Candidate slot index ${selectedSlotIndex} does not exist on proposal`,
    );
  }
  return {
    ...proposal,
    status: 'APPROVED',
    selectedSlotIndex,
    approvedWindowId,
    approvedBy: actorId,
    updatedAtUtc: now,
  };
}

export function rejectScheduleProposal(
  proposal: ScheduleProposalRecord,
  reason: string,
  now: Date,
): ScheduleProposalRecord {
  if (proposal.status !== 'PROPOSED' && proposal.status !== 'ABSTAINED') {
    throw new SchedulingStateConflictError(
      `Cannot reject ScheduleProposal in status ${proposal.status}`,
    );
  }
  return {
    ...proposal,
    status: 'REJECTED',
    rejectedReason: reason,
    updatedAtUtc: now,
  };
}

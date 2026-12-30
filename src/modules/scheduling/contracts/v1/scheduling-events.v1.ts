import {
  businessFactVersion,
  type BusinessFactEnvelope,
} from '@platform/events';

export const SCHEDULING_WINDOW_CREATED_EVENT_TYPE = 'scheduling.window.created';
export const SCHEDULING_WINDOW_COMPLETED_EVENT_TYPE =
  'scheduling.window.completed';
export const SCHEDULING_PM_OCCURRENCE_MATERIALIZED_EVENT_TYPE =
  'scheduling.pm_occurrence.materialized';
export const SCHEDULING_PROPOSAL_APPROVED_EVENT_TYPE =
  'scheduling.proposal.approved';

export const SCHEDULING_EVENT_VERSION = businessFactVersion(1);

export interface SchedulingWindowFactPayloadV1 {
  readonly window_id: string;
  readonly status: string;
  readonly starts_at_utc: string;
  readonly ends_at_utc: string;
  readonly actor_id: string;
}

export interface SchedulingPmMaterializedPayloadV1 {
  readonly schedule_id: string;
  readonly occurrence_id: string;
  readonly ticket_id: number;
  readonly activity_id: string;
  readonly window_id: string | null;
}

export interface SchedulingProposalApprovedPayloadV1 {
  readonly proposal_id: string;
  readonly window_id: string;
  readonly activity_id: string | null;
  readonly actor_id: string;
}

export type SchedulingWindowCreatedFact = BusinessFactEnvelope<
  SchedulingWindowFactPayloadV1,
  typeof SCHEDULING_WINDOW_CREATED_EVENT_TYPE,
  typeof SCHEDULING_EVENT_VERSION
>;

export type SchedulingWindowCompletedFact = BusinessFactEnvelope<
  SchedulingWindowFactPayloadV1,
  typeof SCHEDULING_WINDOW_COMPLETED_EVENT_TYPE,
  typeof SCHEDULING_EVENT_VERSION
>;

export type SchedulingPmMaterializedFact = BusinessFactEnvelope<
  SchedulingPmMaterializedPayloadV1,
  typeof SCHEDULING_PM_OCCURRENCE_MATERIALIZED_EVENT_TYPE,
  typeof SCHEDULING_EVENT_VERSION
>;

export type SchedulingProposalApprovedFact = BusinessFactEnvelope<
  SchedulingProposalApprovedPayloadV1,
  typeof SCHEDULING_PROPOSAL_APPROVED_EVENT_TYPE,
  typeof SCHEDULING_EVENT_VERSION
>;

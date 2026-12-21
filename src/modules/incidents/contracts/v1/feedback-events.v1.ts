import {
  businessFactVersion,
  type BusinessFactEnvelope,
} from '@platform/events';

/** Outbox event type emitted when an engineer submits feedback on an Incident. */
export const INCIDENT_FEEDBACK_SUBMITTED_EVENT_TYPE =
  'incidents.feedback.submitted';

/** Outbox event schema version for `incidents.feedback.submitted`. */
export const INCIDENT_FEEDBACK_SUBMITTED_EVENT_VERSION = businessFactVersion(1);

/** Engineer rating label aligned with Data Platform `OperatorFeedbackV1`. */
export type IncidentFeedbackLabel =
  'accurate' | 'false_positive' | 'wrong_rca' | 'unhelpful_checklist';

/**
 * Payload emitted on `incidents.feedback.submitted` (v1).
 * Mirrors `ar-imms-data-platform` `OperatorFeedbackV1` so the knowledge
 * flywheel consumer only indexes cases with `verified_by_engineer === true`.
 */
export interface IncidentFeedbackSubmittedPayload {
  readonly incident_id: string;
  readonly investigation_id: string | null;
  readonly label: IncidentFeedbackLabel;
  readonly confirmed_root_cause: string | null;
  readonly effective_steps: readonly string[];
  readonly verified_by_engineer: boolean;
  readonly asset_type?: string | null;
  readonly service?: string | null;
  readonly notes: string | null;
  readonly submitted_at: string;
}

/** Business fact envelope for operator feedback events. */
export type IncidentFeedbackSubmittedFact = BusinessFactEnvelope<
  IncidentFeedbackSubmittedPayload,
  typeof INCIDENT_FEEDBACK_SUBMITTED_EVENT_TYPE,
  typeof INCIDENT_FEEDBACK_SUBMITTED_EVENT_VERSION
>;

import type { UnitOfWorkContext } from '@platform/events';

export const INCIDENT_ALERT_CORRELATOR_PORT = Symbol(
  'INCIDENT_ALERT_CORRELATOR_PORT',
);
export const PAIRWISE_ADJUDICATOR_PORT = Symbol('PAIRWISE_ADJUDICATOR_PORT');
export const INCIDENT_LIFECYCLE_COMMANDS_PORT = Symbol(
  'INCIDENT_LIFECYCLE_COMMANDS_PORT',
);

export type IncidentStatus =
  | 'CANDIDATE'
  | 'DISMISSED'
  | 'OPEN'
  | 'INVESTIGATING'
  | 'REMEDIATING'
  | 'VERIFYING'
  | 'RESOLVED'
  | 'CLOSED';

export type IncidentSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export type IncidentSignalClass =
  'metric' | 'log' | 'trace' | 'availability' | 'anomaly';

export type IncidentAlertLinkStatus = 'LINKED' | 'UNRESOLVED';

export type CorrelateAlertDisposition =
  'CREATED' | 'ATTACHED' | 'IGNORED_ORPHAN_RESOLVED';

export interface IncidentCommittedEvent {
  readonly seq: number;
  readonly eventId: string;
  readonly type:
    | 'incident.candidate_created'
    | 'incident.status_changed'
    | 'incident.investigation_requested'
    | 'incident.investigation_started'
    | 'incident.investigation_ready'
    | 'incident.investigation_failed'
    | 'incident.recovery_observed';
  readonly incidentId: string;
  readonly occurredAt: Date;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface CorrelatableAlertInput {
  readonly alertId: string;
  readonly fingerprint: string;
  readonly ruleUid: string;
  readonly signalClass: IncidentSignalClass;
  readonly assetRef: string | null;
  readonly linkStatus: IncidentAlertLinkStatus;
  readonly correlationScopeKey?: string;
  readonly severity: IncidentSeverity;
  readonly status: 'firing' | 'resolved';
  readonly startsAt: Date;
  readonly endsAt: Date | null;
  readonly lastSeenAt: Date;
  readonly occurrenceCount: number;
  readonly labels: Readonly<Record<string, string>>;
}

export interface CorrelateAlertResult {
  readonly incidentId: string | null;
  readonly created: boolean;
  readonly recoveryTriggered: boolean;
  readonly disposition?: CorrelateAlertDisposition;
  readonly pendingEvents?: readonly IncidentCommittedEvent[];
}

export interface IncidentAlertCorrelatorPort {
  correlateAlert(
    alert: CorrelatableAlertInput,
    context: UnitOfWorkContext,
  ): Promise<CorrelateAlertResult>;
  publishCommittedEvents?(events: readonly IncidentCommittedEvent[]): void;
}

export interface PairwiseAdjudicationCandidate {
  readonly incidentId: string;
  readonly title: string;
  readonly assetRefs: readonly string[];
  readonly lastAlertAt: Date;
}

export interface PairwiseAdjudicationDecision {
  readonly shouldMerge: boolean;
  readonly confidence: number;
  readonly reason: string;
}

export interface PairwiseAdjudicatorPort {
  adjudicate(
    alert: CorrelatableAlertInput,
    candidates: readonly PairwiseAdjudicationCandidate[],
  ): Promise<PairwiseAdjudicationDecision>;
}

export interface IncidentLifecycleCommandsPort {
  markRemediating(
    incidentId: string,
    activityId: string,
    ticketId: number,
    actor: { readonly type: string; readonly id: string },
    context: UnitOfWorkContext,
  ): Promise<void>;
}

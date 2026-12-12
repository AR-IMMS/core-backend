import { IncidentStateConflictError } from './incident.errors';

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

export type SignalClass =
  'metric' | 'log' | 'trace' | 'availability' | 'anomaly';

export type AlertLinkStatus = 'LINKED' | 'UNRESOLVED';

export type IncidentEventType =
  | 'incident.candidate_created'
  | 'incident.status_changed'
  | 'incident.investigation_ready'
  | 'incident.recovery_observed';

export interface IncidentLinkedAlert {
  readonly alertId: string;
  readonly fingerprint: string;
  readonly ruleUid: string;
  readonly signalClass: SignalClass;
  readonly assetRef: string | null;
  readonly linkStatus: AlertLinkStatus;
  readonly severity: IncidentSeverity;
  readonly status: 'firing' | 'resolved';
  readonly startsAt: Date;
  readonly endsAt: Date | null;
  readonly lastSeenAt: Date;
  readonly occurrenceCount: number;
  readonly labels: Readonly<Record<string, string>>;
}

export interface InvestigationHypothesis {
  readonly root_asset_ref: string;
  readonly confidence: number;
  readonly summary: string;
  readonly evidence_refs: readonly string[];
}

export interface InvestigationMissingDataFlag {
  readonly asset_ref: string;
  readonly signal: string;
  readonly status: 'stale' | 'missing_data' | 'partial';
  readonly staleness_s: number | null;
}

export interface InvestigationChecklistDraftItem {
  readonly step_id: string;
  readonly title: string;
  readonly runbook_ref: string | null;
  readonly risk: 'LOW' | 'MEDIUM' | 'HIGH';
}

export interface InvestigationCost {
  readonly tool_calls: number;
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
  readonly wall_clock_ms: number;
}

export interface InvestigationReportRecord {
  readonly investigation_id: string;
  readonly model: string;
  readonly graph_version: string | null;
  readonly hypotheses: readonly InvestigationHypothesis[];
  readonly missing_data: readonly InvestigationMissingDataFlag[];
  readonly checklist_draft: readonly InvestigationChecklistDraftItem[];
  readonly cost: InvestigationCost;
  readonly generated_at: string;
}

export interface IncidentRecord {
  readonly incidentId: string;
  readonly title: string;
  readonly status: IncidentStatus;
  readonly severity: IncidentSeverity;
  readonly derivedSeverity: IncidentSeverity;
  readonly severityOverridden: boolean;
  readonly siteId: string | null;
  readonly roomId: string | null;
  readonly rootAssetRef: string | null;
  readonly assetRefs: readonly string[];
  readonly targetKeys: readonly string[];
  readonly alerts: readonly IncidentLinkedAlert[];
  readonly investigations: readonly InvestigationReportRecord[];
  readonly maintenanceActivityIds: readonly string[];
  readonly ticketId: number | null;
  readonly recoveryObserved: boolean;
  readonly dismissReason: string | null;
  readonly resolutionSummary: string | null;
  readonly closureNote: string | null;
  readonly openedAt: Date;
  readonly lastAlertAt: Date;
  readonly updatedAt: Date;
  readonly auditSequence: number;
}

export interface IncidentTicketDraftRecord {
  readonly draftId: string;
  readonly revision: string;
  readonly incidentId: string;
  readonly title: string;
  readonly description: string;
  readonly assetIds: readonly string[];
  readonly createdAt: Date;
}

export interface IncidentEventRecord {
  readonly seq: number;
  readonly eventId: string;
  readonly type: IncidentEventType;
  readonly incidentId: string;
  readonly occurredAt: Date;
  readonly payload: Readonly<Record<string, unknown>>;
}

const SEVERITY_RANK: Readonly<Record<IncidentSeverity, number>> = {
  CRITICAL: 4,
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
};

const ALLOWED_TRANSITIONS: Readonly<
  Record<IncidentStatus, readonly IncidentStatus[]>
> = {
  CANDIDATE: ['OPEN', 'DISMISSED'],
  DISMISSED: [],
  OPEN: ['INVESTIGATING', 'REMEDIATING', 'VERIFYING'],
  INVESTIGATING: ['REMEDIATING', 'VERIFYING'],
  REMEDIATING: ['VERIFYING'],
  VERIFYING: ['RESOLVED'],
  RESOLVED: ['CLOSED'],
  CLOSED: [],
};

export function maxSeverity(
  a: IncidentSeverity,
  b: IncidentSeverity,
): IncidentSeverity {
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
}

export function assertTransition(
  current: IncidentStatus,
  target: IncidentStatus,
): void {
  if (!ALLOWED_TRANSITIONS[current].includes(target)) {
    throw new IncidentStateConflictError(
      `Cannot transition Incident from ${current} to ${target}`,
    );
  }
}

export function canAcceptInvestigation(status: IncidentStatus): boolean {
  return status === 'OPEN' || status === 'INVESTIGATING';
}

export function canCreateTicketDraft(status: IncidentStatus): boolean {
  return (
    status === 'OPEN' || status === 'INVESTIGATING' || status === 'REMEDIATING'
  );
}

export function isActiveCorrelationStatus(status: IncidentStatus): boolean {
  return (
    status === 'CANDIDATE' ||
    status === 'OPEN' ||
    status === 'INVESTIGATING' ||
    status === 'REMEDIATING' ||
    status === 'VERIFYING'
  );
}

export function allAlertsResolved(
  alerts: readonly IncidentLinkedAlert[],
): boolean {
  return (
    alerts.length > 0 && alerts.every((alert) => alert.status === 'resolved')
  );
}

export function deriveUnresolvedTargetKey(
  ruleUid: string,
  labels: Readonly<Record<string, string>>,
  fingerprint: string,
): string {
  const host = nonEmpty(labels.host_name) ?? nonEmpty(labels.hostname);
  const service =
    nonEmpty(labels.service_name) ??
    nonEmpty(labels.service) ??
    nonEmpty(labels.exported_service);
  const container =
    nonEmpty(labels.container_name) ?? nonEmpty(labels.container);
  const entity = host ?? service ?? container ?? fingerprint;
  return `${ruleUid}::${entity.toLowerCase()}`;
}

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

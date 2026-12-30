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

export type IncidentListSort =
  | 'incident_id_asc'
  | 'opened_at_desc'
  | 'opened_at_asc'
  | 'updated_at_desc'
  | 'severity_desc';

export type SignalClass =
  'metric' | 'log' | 'trace' | 'availability' | 'anomaly';

export type AlertLinkStatus = 'LINKED' | 'UNRESOLVED';

export type IncidentEventType =
  | 'incident.candidate_created'
  | 'incident.status_changed'
  | 'incident.investigation_requested'
  | 'incident.investigation_started'
  | 'incident.investigation_ready'
  | 'incident.investigation_failed'
  | 'incident.recovery_observed';

export type InvestigationRunStatus =
  'REQUESTED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'TIMED_OUT';

export interface InvestigationRunRecord {
  readonly investigationId: string;
  readonly status: InvestigationRunStatus;
  readonly requestedAt: string;
  readonly completedAt: string | null;
  readonly failureCode: string | null;
}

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

export type InvestigationBriefStatus = 'ok' | 'degraded' | 'abstain';

export interface InvestigationTimelineItem {
  readonly asset_ref: string;
  readonly signal_type: 'metric' | 'log' | 'trace' | 'event';
  readonly signal_name: string;
  readonly onset_at: string;
  readonly score: number;
  readonly deviation: string;
  readonly observed?: number | string | null;
  readonly baseline?: number | string | null;
}

export interface InvestigationCitation {
  readonly doc_id: string;
  readonly title?: string | null;
  readonly source_uri?: string | null;
  readonly score?: number | null;
}

export interface InvestigationReportRecord {
  readonly investigation_id: string;
  readonly model: string;
  readonly graph_version: string | null;
  readonly status?: InvestigationBriefStatus;
  readonly snapshot_id?: string | null;
  readonly onset_at?: string | null;
  readonly timeline?: readonly InvestigationTimelineItem[];
  readonly rag_abstained?: boolean;
  readonly abstain_reason?: string | null;
  readonly citations?: readonly InvestigationCitation[];
  readonly summary?: string | null;
  readonly worklog_draft?: string | null;
  readonly release_id?: string | null;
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
  readonly rackId?: string | null;
  readonly rootAssetRef: string | null;
  readonly assetRefs: readonly string[];
  readonly targetKeys: readonly string[];
  readonly alerts: readonly IncidentLinkedAlert[];
  readonly investigations: readonly InvestigationReportRecord[];
  readonly investigationRuns: readonly InvestigationRunRecord[];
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

/** Maps incident severity to a sortable numeric rank (CRITICAL=4 .. LOW=1). */
export function incidentSeverityRank(severity: IncidentSeverity): number {
  return SEVERITY_RANK[severity];
}

const ALLOWED_TRANSITIONS: Readonly<
  Record<IncidentStatus, readonly IncidentStatus[]>
> = {
  CANDIDATE: ['OPEN', 'DISMISSED'],
  DISMISSED: [],
  OPEN: ['INVESTIGATING', 'REMEDIATING', 'VERIFYING', 'RESOLVED'],
  INVESTIGATING: ['REMEDIATING', 'VERIFYING', 'RESOLVED'],
  REMEDIATING: ['VERIFYING', 'RESOLVED'],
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
  return (
    status === 'OPEN' || status === 'INVESTIGATING' || status === 'REMEDIATING'
  );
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

export function requestInvestigation(
  incident: IncidentRecord,
  investigationId: string,
  requestedAt: Date,
): IncidentRecord {
  if (
    incident.investigationRuns.some(
      (run) => run.investigationId === investigationId,
    )
  ) {
    return incident;
  }
  const run: InvestigationRunRecord = {
    investigationId,
    status: 'REQUESTED',
    requestedAt: requestedAt.toISOString(),
    completedAt: null,
    failureCode: null,
  };
  return {
    ...incident,
    investigationRuns: [...incident.investigationRuns, run],
    updatedAt: requestedAt,
  };
}

export function startInvestigation(
  incident: IncidentRecord,
  investigationId: string,
  startedAt: Date,
): {
  readonly incident: IncidentRecord;
  readonly started: boolean;
  readonly skipped: boolean;
} {
  if (incident.status !== 'OPEN' && incident.status !== 'INVESTIGATING') {
    return { incident, started: false, skipped: true };
  }
  const alreadyCompletedOrTerminal = incident.investigationRuns.some(
    (run) =>
      run.investigationId === investigationId &&
      (run.status === 'COMPLETED' ||
        run.status === 'FAILED' ||
        run.status === 'TIMED_OUT'),
  );
  if (alreadyCompletedOrTerminal) {
    return { incident, started: false, skipped: true };
  }

  let found = false;
  const nextRuns: InvestigationRunRecord[] = incident.investigationRuns.map(
    (run) => {
      if (run.investigationId !== investigationId) return run;
      found = true;
      return run.status === 'REQUESTED'
        ? { ...run, status: 'RUNNING' as const }
        : run;
    },
  );
  if (!found) {
    nextRuns.push({
      investigationId,
      status: 'RUNNING',
      requestedAt: startedAt.toISOString(),
      completedAt: null,
      failureCode: null,
    });
  }
  const transitioned = incident.status === 'OPEN';
  return {
    incident: {
      ...incident,
      status: 'INVESTIGATING',
      investigationRuns: nextRuns,
      updatedAt: startedAt,
    },
    started: transitioned || !found,
    skipped: false,
  };
}

export function completeInvestigationRun(
  incident: IncidentRecord,
  investigationId: string,
  completedAt: Date,
): IncidentRecord {
  const completedIso = completedAt.toISOString();
  let found = false;
  const nextRuns: InvestigationRunRecord[] = incident.investigationRuns.map(
    (run) => {
      if (run.investigationId !== investigationId) return run;
      found = true;
      return {
        ...run,
        status: 'COMPLETED' as const,
        completedAt: run.completedAt ?? completedIso,
        failureCode: null,
      };
    },
  );
  if (!found) {
    nextRuns.push({
      investigationId,
      status: 'COMPLETED',
      requestedAt: completedIso,
      completedAt: completedIso,
      failureCode: null,
    });
  }
  return {
    ...incident,
    investigationRuns: nextRuns,
  };
}

export function failInvestigationRun(
  incident: IncidentRecord,
  investigationId: string,
  failureCode: string,
  failedAt: Date,
): { readonly incident: IncidentRecord; readonly updated: boolean } {
  const failedStatus: InvestigationRunStatus =
    failureCode === 'TIMED_OUT' ? 'TIMED_OUT' : 'FAILED';
  const failedIso = failedAt.toISOString();
  let updated = false;
  let found = false;
  const nextRuns: InvestigationRunRecord[] = incident.investigationRuns.map(
    (run) => {
      if (run.investigationId !== investigationId) return run;
      found = true;
      if (run.status === 'COMPLETED') return run;
      updated = run.status !== failedStatus || run.failureCode !== failureCode;
      return {
        ...run,
        status: failedStatus,
        completedAt: run.completedAt ?? failedIso,
        failureCode,
      };
    },
  );
  if (!found) {
    updated = true;
    nextRuns.push({
      investigationId,
      status: failedStatus,
      requestedAt: failedIso,
      completedAt: failedIso,
      failureCode,
    });
  }
  if (!updated) return { incident, updated: false };
  return {
    incident: {
      ...incident,
      investigationRuns: nextRuns,
      updatedAt: failedAt,
    },
    updated: true,
  };
}

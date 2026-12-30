import type {
  AssetRef,
  LinkStatus,
  TelemetryTargetHint,
} from '@modules/asset-topology';

export type SignalClass =
  'metric' | 'log' | 'trace' | 'availability' | 'anomaly';

export type IncidentSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export type AlertStatus = 'firing' | 'resolved';

export type AlertSource = 'grafana' | 'anomaly_detector' | 'external';

export type AlertSuppressionState =
  'NONE' | 'ASSET_MAINTENANCE' | 'SCHEDULED_WINDOW';

export type AlertListSort =
  'alert_id_asc' | 'last_seen_at_desc' | 'starts_at_desc' | 'severity_desc';

const ALERT_SEVERITY_RANK: Readonly<Record<IncidentSeverity, number>> = {
  CRITICAL: 4,
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
};

/** Maps alert severity to a sortable numeric rank (CRITICAL=4 .. LOW=1). */
export function alertSeverityRank(severity: IncidentSeverity): number {
  return ALERT_SEVERITY_RANK[severity];
}

export interface IncomingAlert {
  readonly fingerprint: string;
  readonly ruleUid: string;
  readonly signalClass: SignalClass;
  readonly severity: IncidentSeverity;
  readonly status: AlertStatus;
  readonly startsAt: Date;
  readonly endsAt: Date | null;
  readonly labels: Readonly<Record<string, string>>;
  readonly targetHint: TelemetryTargetHint;
}

export interface NormalizedAlertRecord {
  readonly alertId: string;
  readonly source?: AlertSource;
  readonly fingerprint: string;
  readonly ruleUid: string;
  readonly signalClass: SignalClass;
  readonly assetRef: AssetRef | null;
  readonly linkStatus: LinkStatus;
  readonly suppressed: boolean;
  readonly suppressionReason: string | null;
  readonly maintenanceWindowId?: string | null;
  readonly incidentId: string | null;
  readonly suppressionState: AlertSuppressionState;
  readonly suppressedByWindowId: string | null;
  readonly siteId: string | null;
  readonly roomId: string | null;
  readonly rackId: string | null;
  readonly severity: IncidentSeverity;
  readonly status: AlertStatus;
  readonly startsAt: Date;
  readonly endsAt: Date | null;
  readonly lastSeenAt: Date;
  readonly occurrenceCount: number;
  readonly labels: Readonly<Record<string, string>>;
  readonly auditSequence: number;
}

export interface GrafanaAlertInput {
  readonly status: AlertStatus;
  readonly fingerprint: string;
  readonly startsAt: string;
  readonly endsAt?: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly annotations?: Readonly<Record<string, string>>;
  readonly generatorURL?: string;
}

export function normalizeSignalClass(
  labels: Readonly<Record<string, string>>,
): SignalClass {
  const raw = labels.signal_class?.trim().toLowerCase();
  if (
    raw === 'metric' ||
    raw === 'log' ||
    raw === 'trace' ||
    raw === 'availability' ||
    raw === 'anomaly'
  ) {
    return raw;
  }
  return 'metric';
}

export function normalizeSeverity(
  labels: Readonly<Record<string, string>>,
): IncidentSeverity {
  const raw = labels.severity?.trim().toLowerCase();
  if (raw === 'critical' || raw === 'p1') return 'CRITICAL';
  if (raw === 'high' || raw === 'error' || raw === 'p2') return 'HIGH';
  if (raw === 'low' || raw === 'info' || raw === 'p4') return 'LOW';
  return 'MEDIUM';
}

export function extractRuleUid(
  labels: Readonly<Record<string, string>>,
  annotations?: Readonly<Record<string, string>>,
): string {
  return (
    nonEmpty(labels.__rule_uid__) ??
    nonEmpty(labels.rule_uid) ??
    nonEmpty(annotations?.rule_uid) ??
    nonEmpty(labels.alertname) ??
    'unknown-rule'
  );
}

export function extractTelemetryHint(
  labels: Readonly<Record<string, string>>,
): TelemetryTargetHint {
  return {
    asset_ref: nonEmpty(labels.asset_ref),
    asset_id: nonEmpty(labels.asset_id),
    node_id: nonEmpty(labels.node_id),
    service_name:
      nonEmpty(labels.service_name) ??
      nonEmpty(labels.service) ??
      nonEmpty(labels.exported_service),
    container_name:
      nonEmpty(labels.container_name) ?? nonEmpty(labels.container),
    host_name:
      nonEmpty(labels.host_name) ??
      nonEmpty(labels.hostname) ??
      nonEmpty(labels.instance_host),
  };
}

export function parseEndsAt(
  status: AlertStatus,
  rawEndsAt: string | undefined,
  fallbackNow: Date,
): Date | null {
  if (status !== 'resolved') {
    return null;
  }
  if (!rawEndsAt) {
    return fallbackNow;
  }
  const parsed = new Date(rawEndsAt);
  if (Number.isNaN(parsed.getTime()) || parsed.getUTCFullYear() < 1971) {
    return fallbackNow;
  }
  return parsed;
}

export function deriveUnresolvedScopeKey(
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

import type {
  AssetRef,
  LinkStatus,
  TelemetryTargetHint,
} from '@modules/asset-topology';

export type SignalClass =
  'metric' | 'log' | 'trace' | 'availability' | 'anomaly';

export type IncidentSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export type AlertStatus = 'firing' | 'resolved';

export interface NormalizedAlertRecord {
  readonly alertId: string;
  readonly fingerprint: string;
  readonly ruleUid: string;
  readonly signalClass: SignalClass;
  readonly assetRef: AssetRef | null;
  readonly linkStatus: LinkStatus;
  readonly incidentId: string | null;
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

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

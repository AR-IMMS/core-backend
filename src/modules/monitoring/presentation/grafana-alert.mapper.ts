import type { IncomingAlertBatch } from '../application/ingest-alerts.use-case';
import {
  extractRuleUid,
  extractTelemetryHint,
  normalizeSeverity,
  normalizeSignalClass,
  parseEndsAt,
  type GrafanaAlertInput,
} from '../domain/normalized-alert';

export function mapGrafanaWebhookToAlertBatch(
  input: {
    readonly status: 'firing' | 'resolved';
    readonly receiver?: string;
    readonly alerts: readonly GrafanaAlertInput[];
  },
  options: {
    readonly idempotencyKey?: string;
    readonly requestContext?: {
      readonly request_id?: string;
      readonly trace_id?: string;
    };
    readonly now: Date;
  },
): IncomingAlertBatch {
  return {
    source: 'grafana',
    sourceInstance: input.receiver,
    idempotencyKey: options.idempotencyKey,
    requestContext: options.requestContext,
    alerts: input.alerts.map((alert) => {
      const parsedStart = new Date(alert.startsAt);
      return {
        fingerprint: alert.fingerprint.trim(),
        ruleUid: extractRuleUid(alert.labels, alert.annotations),
        signalClass: normalizeSignalClass(alert.labels),
        severity: normalizeSeverity(alert.labels),
        status: alert.status,
        startsAt: Number.isNaN(parsedStart.getTime())
          ? options.now
          : parsedStart,
        endsAt: parseEndsAt(alert.status, alert.endsAt, options.now),
        labels: alert.labels,
        targetHint: extractTelemetryHint(alert.labels),
      };
    }),
  };
}

import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  ASSET_GRAPH_QUERIES_PORT,
  type AssetGraphQueriesPort,
} from '@modules/asset-topology';
import {
  INCIDENT_ALERT_CORRELATOR_PORT,
  type IncidentAlertCorrelatorPort,
} from '@modules/incidents';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
  OUTBOX_WRITER_PORT,
  UNIT_OF_WORK_PORT,
  type AuditFactV2,
  type OutboxWriterPort,
  type UnitOfWorkPort,
} from '@platform/events';
import {
  extractRuleUid,
  extractTelemetryHint,
  normalizeSeverity,
  normalizeSignalClass,
  parseEndsAt,
  type GrafanaAlertInput,
} from '../domain/normalized-alert';
import type {
  AlertIngestSummary,
  MonitoringAlertStorePort,
} from './monitoring-alert-store.port';
import {
  MONITORING_ALERT_STORE,
  MONITORING_CLOCK,
  MONITORING_ID_GENERATOR,
} from './monitoring-alert-store.token';

export class WebhookIdempotencyConflictError extends Error {
  constructor(key: string) {
    super(`Idempotency-Key "${key}" was reused with a different payload`);
    this.name = 'WebhookIdempotencyConflictError';
  }
}

export interface IngestGrafanaWebhookInput {
  readonly status: 'firing' | 'resolved';
  readonly receiver?: string;
  readonly alerts: readonly GrafanaAlertInput[];
  readonly idempotencyKey?: string;
  readonly requestContext?: {
    readonly request_id?: string;
    readonly trace_id?: string;
  };
}

@Injectable()
export class IngestGrafanaAlertsUseCase {
  constructor(
    @Inject(MONITORING_ALERT_STORE)
    private readonly store: MonitoringAlertStorePort,
    @Inject(ASSET_GRAPH_QUERIES_PORT)
    private readonly assetGraph: AssetGraphQueriesPort,
    @Inject(INCIDENT_ALERT_CORRELATOR_PORT)
    private readonly correlator: IncidentAlertCorrelatorPort,
    @Inject(UNIT_OF_WORK_PORT)
    private readonly unitOfWork: UnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT)
    private readonly outbox: OutboxWriterPort,
    @Inject(MONITORING_CLOCK)
    private readonly now: () => Date = () => new Date(),
    @Inject(MONITORING_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
  ) {}

  async execute(input: IngestGrafanaWebhookInput): Promise<AlertIngestSummary> {
    const payloadHash = createHash('sha256')
      .update(
        JSON.stringify({
          status: input.status,
          alerts: input.alerts.map((a) => ({
            status: a.status,
            fingerprint: a.fingerprint,
            startsAt: a.startsAt,
            endsAt: a.endsAt ?? null,
            labels: a.labels,
          })),
        }),
      )
      .digest('hex');

    if (input.idempotencyKey) {
      const cached = await this.store.findWebhookIdempotency(
        input.idempotencyKey,
      );
      if (cached) {
        if (cached.payloadHash !== payloadHash) {
          throw new WebhookIdempotencyConflictError(input.idempotencyKey);
        }
        return cached.result;
      }
    }

    // Resolve Asset Graph targets prior to opening the MongoDB transaction.
    const currentNow = this.now();
    const prepared = await Promise.all(
      input.alerts.map(async (alert) => {
        const hint = extractTelemetryHint(alert.labels);
        const link = await this.assetGraph.resolveTelemetryTarget(hint);
        const startsAt = new Date(alert.startsAt);
        const endsAt = parseEndsAt(alert.status, alert.endsAt, currentNow);
        return {
          alertId: `alt-${this.generateId()}`,
          fingerprint: alert.fingerprint.trim(),
          ruleUid: extractRuleUid(alert.labels, alert.annotations),
          signalClass: normalizeSignalClass(alert.labels),
          assetRef: link.asset_ref,
          linkStatus: link.link_status,
          incidentId: null,
          severity: normalizeSeverity(alert.labels),
          status: alert.status,
          startsAt: Number.isNaN(startsAt.getTime()) ? currentNow : startsAt,
          endsAt,
          lastSeenAt: currentNow,
          labels: alert.labels,
        };
      }),
    );

    return this.unitOfWork.run(async (context) => {
      if (input.idempotencyKey) {
        const cachedInTx = await this.store.findWebhookIdempotency(
          input.idempotencyKey,
          context,
        );
        if (cachedInTx) {
          if (cachedInTx.payloadHash !== payloadHash) {
            throw new WebhookIdempotencyConflictError(input.idempotencyKey);
          }
          return cachedInTx.result;
        }
      }

      let deduplicated = 0;
      let linked = 0;
      let unresolved = 0;
      const incidentIds = new Set<string>();

      for (const item of prepared) {
        const result = await this.store.upsertAlert(item, context);
        if (result.deduplicated) {
          deduplicated += 1;
        }
        if (result.alert.linkStatus === 'LINKED') {
          linked += 1;
        } else {
          unresolved += 1;
        }
        const correlated = await this.correlator.correlateAlert(
          {
            alertId: result.alert.alertId,
            fingerprint: result.alert.fingerprint,
            ruleUid: result.alert.ruleUid,
            signalClass: result.alert.signalClass,
            assetRef: result.alert.assetRef,
            linkStatus: result.alert.linkStatus,
            severity: result.alert.severity,
            status: result.alert.status,
            startsAt: result.alert.startsAt,
            endsAt: result.alert.endsAt,
            lastSeenAt: result.alert.lastSeenAt,
            occurrenceCount: result.alert.occurrenceCount,
            labels: result.alert.labels,
          },
          context,
        );
        if (result.alert.incidentId !== correlated.incidentId) {
          await this.store.attachIncidentId(
            result.alert.alertId,
            correlated.incidentId,
            context,
          );
        }
        incidentIds.add(correlated.incidentId);
      }

      const summary: AlertIngestSummary = {
        received: prepared.length,
        deduplicated,
        linked,
        unresolved,
        affected_incident_ids: [...incidentIds].sort(),
      };

      if (input.idempotencyKey) {
        await this.store.saveWebhookIdempotency(
          {
            key: input.idempotencyKey,
            payloadHash,
            result: summary,
          },
          context,
        );
      }

      await this.outbox.append(
        this.buildAuditFact(summary, input.receiver, input.requestContext),
        context,
      );

      return summary;
    });
  }

  private buildAuditFact(
    summary: AlertIngestSummary,
    receiver: string | undefined,
    context?: {
      readonly request_id?: string;
      readonly trace_id?: string;
    },
  ): AuditFactV2 {
    return {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: 'monitoring',
      occurred_at: this.now().toISOString(),
      resource: {
        type: 'monitoring.webhook-batch',
        id: this.generateId(),
        sequence: 1,
      },
      payload: {
        actor: {
          type: 'system',
          id: receiver?.trim() ? `grafana:${receiver.trim()}` : 'grafana',
        },
        action: 'monitoring.grafana_alerts.ingested',
        changes: [
          { field: 'received', after: summary.received },
          { field: 'deduplicated', after: summary.deduplicated },
          { field: 'linked', after: summary.linked },
          { field: 'unresolved', after: summary.unresolved },
        ],
      },
      context: context ?? {},
    };
  }
}

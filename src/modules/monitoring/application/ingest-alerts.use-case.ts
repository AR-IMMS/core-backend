import { Inject, Injectable, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  ASSET_GRAPH_QUERIES_PORT,
  type AssetGraphQueriesPort,
} from '@modules/asset-topology';
import {
  MAINTENANCE_WINDOW_QUERIES_PORT,
  type MaintenanceWindowQueriesPort,
} from '@modules/maintenance/contracts';
import {
  INCIDENT_ALERT_CORRELATOR_PORT,
  type IncidentAlertCorrelatorPort,
  type IncidentCommittedEvent,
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
  ALERT_SUPPRESSION_WINDOW_EVALUATOR_PORT,
  type AlertSuppressionWindowEvaluatorPort,
} from '../contracts';
import {
  deriveUnresolvedScopeKey,
  type AlertSource,
  type IncomingAlert,
} from '../domain/normalized-alert';
import { KeyedAsyncMutex } from './keyed-async-mutex';
import type {
  AlertIngestSummary,
  MonitoringAlertStorePort,
} from './monitoring-alert-store.port';
import {
  MONITORING_ALERT_STORE,
  MONITORING_CLOCK,
  MONITORING_ID_GENERATOR,
} from './monitoring-alert-store.token';

export class AlertIdempotencyConflictError extends Error {
  constructor(key: string) {
    super(`Idempotency-Key "${key}" was reused with a different payload`);
    this.name = 'AlertIdempotencyConflictError';
  }
}

export interface IncomingAlertBatch {
  readonly source: AlertSource;
  readonly sourceInstance?: string;
  readonly alerts: readonly IncomingAlert[];
  readonly idempotencyKey?: string;
  readonly requestContext?: {
    readonly request_id?: string;
    readonly trace_id?: string;
  };
}

@Injectable()
export class IngestAlertsUseCase {
  private readonly mutex = new KeyedAsyncMutex();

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
    @Optional()
    @Inject(ALERT_SUPPRESSION_WINDOW_EVALUATOR_PORT)
    private readonly windowEvaluator?: AlertSuppressionWindowEvaluatorPort,
    @Optional()
    @Inject(MAINTENANCE_WINDOW_QUERIES_PORT)
    private readonly maintenanceWindows?: MaintenanceWindowQueriesPort,
  ) {}

  async execute(input: IncomingAlertBatch): Promise<AlertIngestSummary> {
    const payloadHash = createHash('sha256')
      .update(
        JSON.stringify({
          source: input.source,
          alerts: input.alerts.map((a) => ({
            status: a.status,
            fingerprint: a.fingerprint,
            ruleUid: a.ruleUid,
            startsAt: a.startsAt.toISOString(),
            endsAt: a.endsAt ? a.endsAt.toISOString() : null,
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
          throw new AlertIdempotencyConflictError(input.idempotencyKey);
        }
        return cached.result;
      }
    }

    // Resolve Asset Graph targets prior to opening the MongoDB transaction.
    const currentNow = this.now();
    const prepared = await Promise.all(
      input.alerts.map(async (alert) => {
        const link = await this.assetGraph.resolveTelemetryTarget(
          alert.targetHint,
        );
        const fingerprint = alert.fingerprint.trim();
        const siteId =
          link.link_status === 'LINKED'
            ? (link.location_scope?.site_id ?? null)
            : null;
        const roomId =
          link.link_status === 'LINKED'
            ? (link.location_scope?.room_id ?? null)
            : null;
        const rackId =
          link.link_status === 'LINKED'
            ? (link.location_scope?.rack_id ?? null)
            : null;

        let suppressed = false;
        let suppressionReason: string | null = null;
        let maintenanceWindowId: string | null = null;
        let suppressionState:
          'NONE' | 'ASSET_MAINTENANCE' | 'SCHEDULED_WINDOW' = 'NONE';
        let suppressedByWindowId: string | null = null;

        if (
          link.link_status === 'LINKED' &&
          link.target_lifecycle_state === 'MAINTENANCE'
        ) {
          suppressed = true;
          suppressionReason = 'MAINTENANCE';
          suppressionState = 'ASSET_MAINTENANCE';
        } else if (
          link.link_status === 'LINKED' &&
          link.asset_ref !== null &&
          this.windowEvaluator
        ) {
          const evaluation = await this.windowEvaluator.evaluateSuppression({
            assetRef: link.asset_ref,
            siteId,
            roomId,
            rackId,
            evaluatedAtUtc: currentNow,
          });
          if (evaluation.decision === 'SUPPRESSED') {
            suppressed = true;
            suppressionReason = 'SCHEDULED_MAINTENANCE_WINDOW';
            maintenanceWindowId = evaluation.windowId;
            suppressionState = 'SCHEDULED_WINDOW';
            suppressedByWindowId = evaluation.windowId;
          }
        } else if (
          link.link_status === 'LINKED' &&
          this.maintenanceWindows &&
          typeof this.assetGraph.resolveLocationScope === 'function'
        ) {
          const scope = await this.assetGraph.resolveLocationScope(
            link.asset_ref,
          );
          const matchedWindow =
            await this.maintenanceWindows.findActiveWindowForTarget({
              assetId: scope.asset_id,
              rackId: scope.rack_id,
              roomId: scope.room_id,
              siteId: scope.site_id,
              at: alert.startsAt,
            });
          if (matchedWindow) {
            suppressed = true;
            suppressionReason = 'SCHEDULED_MAINTENANCE_WINDOW';
            maintenanceWindowId = matchedWindow.windowId;
            suppressionState = 'SCHEDULED_WINDOW';
            suppressedByWindowId = matchedWindow.windowId;
          }
        }
        const correlationScopeKey =
          link.link_status === 'LINKED'
            ? (link.correlation_scope_key ?? `ref:${link.asset_ref}`)
            : `unresolved:${deriveUnresolvedScopeKey(
                alert.ruleUid,
                alert.labels,
                fingerprint,
              )}`;
        return {
          alertId: `alt-${this.generateId()}`,
          source: input.source,
          fingerprint,
          ruleUid: alert.ruleUid,
          signalClass: alert.signalClass,
          assetRef: link.asset_ref,
          linkStatus: link.link_status,
          suppressed,
          suppressionReason,
          maintenanceWindowId,
          suppressionState,
          suppressedByWindowId,
          siteId,
          roomId,
          rackId,
          correlationScopeKey,
          incidentId: null,
          severity: alert.severity,
          status: alert.status,
          startsAt: alert.startsAt,
          endsAt: alert.endsAt,
          lastSeenAt: currentNow,
          labels: alert.labels,
        };
      }),
    );

    const partitionKeys = [
      ...new Set(prepared.map((item) => item.correlationScopeKey)),
    ];
    if (partitionKeys.length === 0 && input.idempotencyKey) {
      partitionKeys.push(`idem:${input.idempotencyKey}`);
    }

    return this.mutex.runExclusive(partitionKeys, async () => {
      if (input.idempotencyKey) {
        const cachedBeforeTx = await this.store.findWebhookIdempotency(
          input.idempotencyKey,
        );
        if (cachedBeforeTx) {
          if (cachedBeforeTx.payloadHash !== payloadHash) {
            throw new AlertIdempotencyConflictError(input.idempotencyKey);
          }
          return cachedBeforeTx.result;
        }
      }

      let committedEvents: IncidentCommittedEvent[] = [];
      let summary: AlertIngestSummary;

      try {
        summary = await this.unitOfWork.run(async (context) => {
          const txEvents: IncidentCommittedEvent[] = [];

          if (input.idempotencyKey) {
            const cachedInTx = await this.store.findWebhookIdempotency(
              input.idempotencyKey,
              context,
            );
            if (cachedInTx) {
              if (cachedInTx.payloadHash !== payloadHash) {
                throw new AlertIdempotencyConflictError(input.idempotencyKey);
              }
              return cachedInTx.result;
            }
          }

          let deduplicated = 0;
          let linked = 0;
          let unresolved = 0;
          let suppressed = 0;
          let ignored = 0;
          const incidentIds = new Set<string>();

          for (const item of prepared) {
            if (item.status === 'resolved') {
              const correlated = await this.correlator.correlateAlert(
                {
                  alertId: item.alertId,
                  fingerprint: item.fingerprint,
                  ruleUid: item.ruleUid,
                  signalClass: item.signalClass,
                  assetRef: item.assetRef,
                  linkStatus: item.linkStatus,
                  correlationScopeKey: item.correlationScopeKey,
                  severity: item.severity,
                  status: item.status,
                  startsAt: item.startsAt,
                  endsAt: item.endsAt,
                  lastSeenAt: item.lastSeenAt,
                  occurrenceCount: 1,
                  labels: item.labels,
                },
                context,
              );
              if (correlated.incidentId === null) {
                if (item.suppressed) {
                  const resolvedSuppressed =
                    await this.store.resolveSuppressedAlert(item, context);
                  if (resolvedSuppressed !== null) {
                    deduplicated += 1;
                    linked += 1;
                    suppressed += 1;
                    continue;
                  }
                }
                ignored += 1;
                continue;
              }

              const result = await this.store.upsertAlert(
                item.suppressed
                  ? { ...item, suppressed: false, suppressionReason: null }
                  : item,
                context,
              );
              if (result.deduplicated) {
                deduplicated += 1;
              }
              if (result.alert.linkStatus === 'LINKED') {
                linked += 1;
              } else {
                unresolved += 1;
              }
              if (result.alert.incidentId !== correlated.incidentId) {
                await this.store.attachIncidentId(
                  result.alert.alertId,
                  correlated.incidentId,
                  context,
                );
              }
              if (correlated.pendingEvents?.length) {
                txEvents.push(...correlated.pendingEvents);
              }
              incidentIds.add(correlated.incidentId);
              continue;
            }

            if (item.suppressed) {
              const result = await this.store.upsertAlert(item, context);
              if (result.deduplicated) {
                deduplicated += 1;
              }
              linked += 1;
              suppressed += 1;
              continue;
            }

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
                correlationScopeKey: item.correlationScopeKey,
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
            if (
              correlated.incidentId !== null &&
              result.alert.incidentId !== correlated.incidentId
            ) {
              await this.store.attachIncidentId(
                result.alert.alertId,
                correlated.incidentId,
                context,
              );
            }
            if (correlated.pendingEvents?.length) {
              txEvents.push(...correlated.pendingEvents);
            }
            if (correlated.incidentId !== null) {
              incidentIds.add(correlated.incidentId);
            }
          }

          const txSummary: AlertIngestSummary = {
            received: prepared.length,
            deduplicated,
            linked,
            unresolved,
            suppressed,
            ignored,
            affected_incident_ids: [...incidentIds].sort(),
          };

          if (input.idempotencyKey) {
            await this.store.saveWebhookIdempotency(
              {
                key: input.idempotencyKey,
                payloadHash,
                result: txSummary,
              },
              context,
            );
          }

          await this.outbox.append(
            this.buildAuditFact(
              txSummary,
              input.source,
              input.sourceInstance,
              input.requestContext,
            ),
            context,
          );

          committedEvents = txEvents;
          return txSummary;
        });
      } catch (error) {
        if (input.idempotencyKey && isDuplicateKeyError(error)) {
          const existing = await this.store.findWebhookIdempotency(
            input.idempotencyKey,
          );
          if (existing) {
            if (existing.payloadHash !== payloadHash) {
              throw new AlertIdempotencyConflictError(input.idempotencyKey);
            }
            return existing.result;
          }
        }
        throw error;
      }

      if (committedEvents.length > 0) {
        this.correlator.publishCommittedEvents?.(committedEvents);
      }

      return summary;
    });
  }

  private buildAuditFact(
    summary: AlertIngestSummary,
    source: AlertSource,
    sourceInstance: string | undefined,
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
          id: sourceInstance?.trim()
            ? `${source}:${sourceInstance.trim()}`
            : source,
        },
        action: 'monitoring.alerts.ingested',
        changes: [
          { field: 'received', after: summary.received },
          { field: 'deduplicated', after: summary.deduplicated },
          { field: 'linked', after: summary.linked },
          { field: 'unresolved', after: summary.unresolved },
          { field: 'suppressed', after: summary.suppressed },
          { field: 'ignored', after: summary.ignored },
        ],
      },
      context: context ?? {},
    };
  }
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { readonly code?: unknown }).code === 11000
  );
}

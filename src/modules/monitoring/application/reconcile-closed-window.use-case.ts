import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  ASSET_GRAPH_QUERIES_PORT,
  type AssetGraphQueriesPort,
} from '@modules/asset-topology';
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
  type MonitoringWindowReconciliationPort,
  type ReconcileClosedWindowInput,
  type WindowReconciliationResultV1,
} from '../contracts';
import {
  deriveUnresolvedScopeKey,
  extractTelemetryHint,
} from '../domain/normalized-alert';
import { KeyedAsyncMutex } from './keyed-async-mutex';
import type { MonitoringAlertStorePort } from './monitoring-alert-store.port';
import {
  MONITORING_ALERT_STORE,
  MONITORING_ID_GENERATOR,
} from './monitoring-alert-store.token';

@Injectable()
export class ReconcileClosedWindowUseCase implements MonitoringWindowReconciliationPort {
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
    @Inject(MONITORING_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
    @Optional()
    @Inject(ALERT_SUPPRESSION_WINDOW_EVALUATOR_PORT)
    private readonly windowEvaluator?: AlertSuppressionWindowEvaluatorPort,
  ) {}

  async reconcileClosedWindow(
    input: ReconcileClosedWindowInput,
  ): Promise<WindowReconciliationResultV1> {
    const firingAlerts = await this.store.listFiringAlertsByWindow(
      input.windowId,
    );

    if (firingAlerts.length === 0) {
      return {
        schema_version: '1.0',
        window_id: input.windowId,
        reconciled_at_utc: input.reconciledAtUtc.toISOString(),
        evaluated_count: 0,
        correlated_count: 0,
        reanchored_window_count: 0,
        retained_asset_maintenance_count: 0,
        affected_incident_ids: [],
      };
    }

    const prepared = await Promise.all(
      firingAlerts.map(async (alert) => {
        const hint = alert.assetRef
          ? { asset_ref: alert.assetRef }
          : extractTelemetryHint(alert.labels);
        const link = await this.assetGraph.resolveTelemetryTarget(hint);
        const correlationScopeKey =
          link.link_status === 'LINKED'
            ? (link.correlation_scope_key ?? `ref:${link.asset_ref}`)
            : `unresolved:${deriveUnresolvedScopeKey(
                alert.ruleUid,
                alert.labels,
                alert.fingerprint,
              )}`;
        return {
          alert,
          link,
          correlationScopeKey,
        };
      }),
    );

    const partitionKeys = [
      ...new Set(prepared.map((item) => item.correlationScopeKey)),
    ];

    return this.mutex.runExclusive(partitionKeys, async () => {
      let committedEvents: IncidentCommittedEvent[] = [];

      const result = await this.unitOfWork.run(async (context) => {
        const txEvents: IncidentCommittedEvent[] = [];
        const incidentIds = new Set<string>();
        let correlatedCount = 0;
        let reanchoredWindowCount = 0;
        let retainedAssetMaintenanceCount = 0;

        for (const item of prepared) {
          const { alert, link, correlationScopeKey } = item;

          if (
            link.link_status === 'LINKED' &&
            link.target_lifecycle_state === 'MAINTENANCE'
          ) {
            await this.store.updateAlertSuppression(
              {
                alertId: alert.alertId,
                suppressionState: 'ASSET_MAINTENANCE',
                suppressedByWindowId: null,
              },
              context,
            );
            retainedAssetMaintenanceCount += 1;
            continue;
          }

          if (
            link.link_status === 'LINKED' &&
            link.asset_ref !== null &&
            this.windowEvaluator
          ) {
            const evaluation = await this.windowEvaluator.evaluateSuppression({
              assetRef: link.asset_ref,
              siteId: link.location_scope?.site_id ?? alert.siteId,
              roomId: link.location_scope?.room_id ?? alert.roomId,
              rackId: link.location_scope?.rack_id ?? alert.rackId,
              evaluatedAtUtc: input.reconciledAtUtc,
            });
            if (
              evaluation.decision === 'SUPPRESSED' &&
              evaluation.windowId !== input.windowId
            ) {
              await this.store.updateAlertSuppression(
                {
                  alertId: alert.alertId,
                  suppressionState: 'SCHEDULED_WINDOW',
                  suppressedByWindowId: evaluation.windowId,
                },
                context,
              );
              reanchoredWindowCount += 1;
              continue;
            }
          }

          await this.store.updateAlertSuppression(
            {
              alertId: alert.alertId,
              suppressionState: 'NONE',
              suppressedByWindowId: null,
            },
            context,
          );

          const correlated = await this.correlator.correlateAlert(
            {
              alertId: alert.alertId,
              fingerprint: alert.fingerprint,
              ruleUid: alert.ruleUid,
              signalClass: alert.signalClass,
              assetRef: link.asset_ref ?? alert.assetRef,
              linkStatus: link.link_status,
              correlationScopeKey,
              severity: alert.severity,
              status: alert.status,
              startsAt: alert.startsAt,
              endsAt: alert.endsAt,
              lastSeenAt: alert.lastSeenAt,
              occurrenceCount: alert.occurrenceCount,
              labels: alert.labels,
            },
            context,
          );

          if (
            correlated.incidentId !== null &&
            alert.incidentId !== correlated.incidentId
          ) {
            await this.store.attachIncidentId(
              alert.alertId,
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
          correlatedCount += 1;
        }

        const reconciliationResult: WindowReconciliationResultV1 = {
          schema_version: '1.0',
          window_id: input.windowId,
          reconciled_at_utc: input.reconciledAtUtc.toISOString(),
          evaluated_count: prepared.length,
          correlated_count: correlatedCount,
          reanchored_window_count: reanchoredWindowCount,
          retained_asset_maintenance_count: retainedAssetMaintenanceCount,
          affected_incident_ids: [...incidentIds].sort(),
        };

        await this.outbox.append(
          this.buildAuditFact(reconciliationResult, input.requestContext),
          context,
        );

        committedEvents = txEvents;
        return reconciliationResult;
      });

      if (committedEvents.length > 0) {
        this.correlator.publishCommittedEvents?.(committedEvents);
      }

      return result;
    });
  }

  private buildAuditFact(
    result: WindowReconciliationResultV1,
    requestContext?: {
      readonly request_id?: string;
      readonly trace_id?: string;
    },
  ): AuditFactV2 {
    return {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: 'monitoring',
      occurred_at: result.reconciled_at_utc,
      resource: {
        type: 'monitoring.window-reconciliation',
        id: result.window_id,
        sequence: 1,
      },
      payload: {
        actor: {
          type: 'system',
          id: 'monitoring:window-reconciler',
        },
        action: 'monitoring.window.reconciled',
        changes: [
          { field: 'evaluated_count', after: result.evaluated_count },
          { field: 'correlated_count', after: result.correlated_count },
          {
            field: 'reanchored_window_count',
            after: result.reanchored_window_count,
          },
          {
            field: 'retained_asset_maintenance_count',
            after: result.retained_asset_maintenance_count,
          },
        ],
      },
      context: requestContext ?? {},
    };
  }
}

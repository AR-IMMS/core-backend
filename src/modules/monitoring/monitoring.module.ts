import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { AssetTopologyModule } from '@modules/asset-topology/asset-topology.module';
import { IncidentsModule } from '@modules/incidents/incidents.module';
import { MaintenanceModule } from '@modules/maintenance/maintenance.module';
import {
  MONITORING_ALERT_QUERIES_PORT,
  MONITORING_WINDOW_RECONCILIATION_PORT,
} from './contracts';
import { AlertRulesUseCases } from './application/alert-rules.use-cases';
import { GRAFANA_ALERT_RULES_PORT } from './application/grafana-alert-rules.port';
import { IngestAlertsUseCase } from './application/ingest-alerts.use-case';
import { ListAlertsUseCase } from './application/list-alerts.use-case';
import { MonitoringAlertQueriesAdapter } from './application/monitoring-alert-queries.adapter';
import { ReconcileClosedWindowUseCase } from './application/reconcile-closed-window.use-case';
import {
  MONITORING_ALERT_STORE,
  MONITORING_CLOCK,
  MONITORING_ID_GENERATOR,
} from './application/monitoring-alert-store.token';
import { HttpGrafanaAlertRulesAdapter } from './infrastructure/http/http-grafana-alert-rules.adapter';
import {
  MONITORING_ALERT_MODEL,
  MONITORING_WEBHOOK_IDEMPOTENCY_MODEL,
  MonitoringAlertSchema,
  MonitoringWebhookIdempotencySchema,
} from './infrastructure/mongodb/monitoring-alert.schema';
import { MongoMonitoringAlertStore } from './infrastructure/mongodb/mongo-monitoring-alert.store';
import { GrafanaWebhookGuard } from './presentation/grafana-webhook.guard';
import { MonitoringAlertRulesController } from './presentation/monitoring-alert-rules.controller';
import { MonitoringController } from './presentation/monitoring.controller';

@Module({
  imports: [
    AssetTopologyModule,
    IncidentsModule,
    MaintenanceModule,
    MongooseModule.forFeature([
      { name: MONITORING_ALERT_MODEL, schema: MonitoringAlertSchema },
      {
        name: MONITORING_WEBHOOK_IDEMPOTENCY_MODEL,
        schema: MonitoringWebhookIdempotencySchema,
      },
    ]),
  ],
  controllers: [MonitoringController, MonitoringAlertRulesController],
  providers: [
    MongoMonitoringAlertStore,
    { provide: MONITORING_ALERT_STORE, useExisting: MongoMonitoringAlertStore },
    { provide: MONITORING_CLOCK, useValue: () => new Date() },
    { provide: MONITORING_ID_GENERATOR, useValue: randomUUID },
    HttpGrafanaAlertRulesAdapter,
    {
      provide: GRAFANA_ALERT_RULES_PORT,
      useExisting: HttpGrafanaAlertRulesAdapter,
    },
    GrafanaWebhookGuard,
    AlertRulesUseCases,
    IngestAlertsUseCase,
    ListAlertsUseCase,
    ReconcileClosedWindowUseCase,
    {
      provide: MONITORING_WINDOW_RECONCILIATION_PORT,
      useExisting: ReconcileClosedWindowUseCase,
    },
    MonitoringAlertQueriesAdapter,
    {
      provide: MONITORING_ALERT_QUERIES_PORT,
      useExisting: MonitoringAlertQueriesAdapter,
    },
  ],
  exports: [
    MONITORING_WINDOW_RECONCILIATION_PORT,
    MONITORING_ALERT_QUERIES_PORT,
  ],
})
export class MonitoringModule {}

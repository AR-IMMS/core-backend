import { TracingModule } from '@/platform/observability/tracing';
import { Module } from '@nestjs/common';
import { ConditionalModule } from '@nestjs/config';
import { TicketModule } from '@modules/ticket/ticket.module';
import { TicketIdentitySyncConsumer } from '@modules/ticket/application/ticket-identity-sync.consumer';
import { TicketMaintenanceLinkConsumer } from '@modules/ticket/application/ticket-maintenance-link.consumer';

import { AuditEventConsumer } from '@modules/audit/application/audit-event.consumer';
import { UserSetupEmailConsumer } from '@modules/iam/application/user-setup-email.consumer';
import { AuditModule } from '@modules/audit/audit.module';
import { AssetTopologyModule } from '@modules/asset-topology/asset-topology.module';
import { IncidentsModule } from '@modules/incidents/incidents.module';
import { MaintenanceModule } from '@modules/maintenance/maintenance.module';
import { InvestigationDispatchConsumer } from '@modules/incidents/application/investigation-dispatch.consumer';
import { FeedbackOutboxNatsConsumer } from '@modules/incidents/application/feedback-outbox-nats.consumer';
import { IncidentInvestigationIngressService } from '@modules/incidents/presentation/restate/incident-investigation-ingress.service';
import { IncidentInvestigationWorkflow } from '@modules/incidents/presentation/restate/incident-investigation.workflow';
import {
  NotificationsModule,
  NotificationDispatchConsumer,
} from '@modules/notifications';
import { RealtimeModule } from '@modules/realtime';
import { MonitoringModule } from '@modules/monitoring/monitoring.module';
import { FleetRevocationOutboxConsumer } from '@modules/agent-management/application/revocation/fleet-revocation-outbox.consumer';
import { AgentManagementModule } from '@modules/agent-management/agent-management.module';
import { IamModule } from '@modules/iam/iam.module';
import { PlatformConfigModule } from '@platform/config';
import { PlatformSecretsModule } from '@platform/secrets';
import { DatabaseModule } from '@platform/database';
import { PlatformEventsModule } from '@platform/events';
import { HealthModule } from '@platform/health';
import { HttpModule } from '@platform/http';
import { PlatformNatsModule } from '@platform/nats';
import { MetricsModule } from '@platform/observability/metrics';
import { PlatformRealtimeModule } from '@platform/realtime';
import { LoggingModule } from '@platform/observability/logging';
import { OutboxRelayScheduler } from './outbox-relay.scheduler';
import { PlatformOrchestrationModule } from '@platform/orchestration';
import { SchedulingModule } from '@modules/scheduling/scheduling.module';
import { MaintenanceWindowWorkflow } from '@modules/scheduling/presentation/restate/maintenance-window.workflow';
import { PmScheduleWorkflow } from '@modules/scheduling/presentation/restate/pm-schedule.workflow';
import { ProactiveSchedulingScanWorkflow } from '@modules/scheduling/presentation/restate/proactive-scheduling-scan.workflow';
import { SchedulingOrchestrationIngressService } from '@modules/scheduling/presentation/restate/scheduling-orchestration-ingress.service';
import { SchedulingMonitoringBridgeModule } from './scheduling-monitoring-bridge.module';
import { TicketCommandsBridgeModule } from './ticket-commands-bridge.module';

/**
 * Composes the shared platform modules used by the Core application.
 */
@Module({
  imports: [
    PlatformConfigModule,
    PlatformSecretsModule,
    ConditionalModule.registerWhen(
      TicketModule,
      (env) => env.TICKET_API_ENABLED === 'true',
      { debug: false },
    ),
    ConditionalModule.registerWhen(
      TicketCommandsBridgeModule,
      (env) => env.TICKET_API_ENABLED === 'true',
      { debug: false },
    ),
    IamModule,
    AssetTopologyModule,
    IncidentsModule,
    MaintenanceModule,
    MonitoringModule,
    SchedulingModule,
    SchedulingMonitoringBridgeModule,
    NotificationsModule,
    RealtimeModule,
    AgentManagementModule,
    HttpModule,
    DatabaseModule,
    PlatformNatsModule,
    PlatformRealtimeModule,
    MetricsModule,
    PlatformEventsModule.register({
      imports: [
        AuditModule,
        IamModule,
        IncidentsModule,
        NotificationsModule,
        AgentManagementModule,
      ],
      consumers: [
        AuditEventConsumer,
        UserSetupEmailConsumer,
        InvestigationDispatchConsumer,
        FeedbackOutboxNatsConsumer,
        NotificationDispatchConsumer,
        FleetRevocationOutboxConsumer,
      ],
      optionalConsumers: [
        TicketIdentitySyncConsumer,
        TicketMaintenanceLinkConsumer,
      ],
    }),
    PlatformOrchestrationModule.register({
      imports: [IncidentsModule, SchedulingModule],
      handlers: [
        IncidentInvestigationIngressService,
        IncidentInvestigationWorkflow,
        SchedulingOrchestrationIngressService,
        MaintenanceWindowWorkflow,
        PmScheduleWorkflow,
        ProactiveSchedulingScanWorkflow,
      ],
    }),
    HealthModule,
    LoggingModule,
    TracingModule,
  ],
  providers: [OutboxRelayScheduler],
})
export class CoreModule {}

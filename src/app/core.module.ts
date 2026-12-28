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
import { NotificationsModule } from '@modules/notifications/notifications.module';
import { NotificationDispatchConsumer } from '@modules/notifications/application/notification-dispatch.consumer';
import { RealtimeModule } from '@modules/realtime/realtime.module';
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
    IamModule,
    AssetTopologyModule,
    IncidentsModule,
    MaintenanceModule,
    MonitoringModule,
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
      imports: [IncidentsModule],
      handlers: [
        IncidentInvestigationIngressService,
        IncidentInvestigationWorkflow,
      ],
    }),
    HealthModule,
    LoggingModule,
    TracingModule,
  ],
  providers: [OutboxRelayScheduler],
})
export class CoreModule {}

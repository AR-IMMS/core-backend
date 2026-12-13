import { TracingModule } from '@/platform/observability/tracing';
import { Module } from '@nestjs/common';
import { ConditionalModule } from '@nestjs/config';
import { TicketModule } from '@modules/ticket/ticket.module';
import { TicketIdentitySyncConsumer } from '@modules/ticket/application/ticket-identity-sync.consumer';

import { AuditEventConsumer } from '@modules/audit/application/audit-event.consumer';
import { UserSetupEmailConsumer } from '@modules/iam/application/user-setup-email.consumer';
import { AuditModule } from '@modules/audit/audit.module';
import { AssetTopologyModule } from '@modules/asset-topology/asset-topology.module';
import { IncidentsModule } from '@modules/incidents/incidents.module';
import { InvestigationDispatchConsumer } from '@modules/incidents/application/investigation-dispatch.consumer';
import { IncidentInvestigationIngressService } from '@modules/incidents/presentation/restate/incident-investigation-ingress.service';
import { IncidentInvestigationWorkflow } from '@modules/incidents/presentation/restate/incident-investigation.workflow';
import { MonitoringModule } from '@modules/monitoring/monitoring.module';
import { FleetRevocationOutboxConsumer } from '@modules/agent-management/application/revocation/fleet-revocation-outbox.consumer';
import {
  EnrollmentEventHandler,
  EnrollmentEventIngress,
} from '@modules/agent-management/presentation/restate/enrollment-event.handler';
import { AgentManagementModule } from '@modules/agent-management/agent-management.module';
import { IamModule } from '@modules/iam/iam.module';
import { PlatformConfigModule } from '@platform/config';
import { DatabaseModule } from '@platform/database';
import { PlatformEventsModule } from '@platform/events';
import { HealthModule } from '@platform/health';
import { HttpModule } from '@platform/http';
import { LoggingModule } from '@platform/observability/logging';
import { OutboxRelayScheduler } from './outbox-relay.scheduler';
import { PlatformOrchestrationModule } from '@platform/orchestration';

/**
 * Composes the shared platform modules used by the Core application.
 */
@Module({
  imports: [
    PlatformConfigModule,
    ConditionalModule.registerWhen(
      TicketModule,
      (env) => env.TICKET_API_ENABLED === 'true',
      { debug: false },
    ),
    IamModule,
    AssetTopologyModule,
    IncidentsModule,
    MonitoringModule,
    AgentManagementModule,
    HttpModule,
    DatabaseModule,
    PlatformEventsModule.register({
      imports: [AuditModule, IamModule, IncidentsModule, AgentManagementModule],
      consumers: [
        AuditEventConsumer,
        UserSetupEmailConsumer,
        InvestigationDispatchConsumer,
        FleetRevocationOutboxConsumer,
      ],
      optionalConsumers: [TicketIdentitySyncConsumer],
    }),
    PlatformOrchestrationModule.register({
      imports: [AgentManagementModule, IncidentsModule],
      handlers: [
        EnrollmentEventHandler,
        EnrollmentEventIngress,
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

import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { AssetTopologyModule } from '@modules/asset-topology/asset-topology.module';
import {
  INCIDENT_ALERT_CORRELATOR_PORT,
  INCIDENT_LIFECYCLE_COMMANDS_PORT,
  INCIDENT_TICKET_LINKS_PORT,
  PAIRWISE_ADJUDICATOR_PORT,
} from './contracts';
import { AiChatService } from './application/ai-chat.service';
import { AI_CHAT_STORE } from './application/ai-chat-store.port';
import { CorrelateAlertUseCase } from './application/correlate-alert.use-case';
import { DeterministicNoOpAdjudicator } from './application/deterministic-noop.adjudicator';
import { FeedbackOutboxNatsConsumer } from './application/feedback-outbox-nats.consumer';
import { IncidentEventBusService } from './application/incident-event-bus.service';
import { IncidentLifecycleUseCases } from './application/incident-lifecycle.use-cases';
import { InvestigationContextBuilder } from './application/investigation-context.builder';
import { InvestigationDispatchConsumer } from './application/investigation-dispatch.consumer';
import { SRE_AGENT_DISPATCH_PORT } from './application/investigation-dispatch.port';
import { INVESTIGATION_WORKFLOW_SIGNAL_PORT } from './application/investigation-workflow-signal.port';
import {
  INCIDENT_CLOCK,
  INCIDENT_ID_GENERATOR,
  INCIDENT_STORE,
} from './application/incident-store.token';
import { HttpSreAgentDispatchAdapter } from './infrastructure/http/http-sre-agent-dispatch.adapter';
import {
  INCIDENT_EVENT_COUNTER_MODEL,
  INCIDENT_EVENT_MODEL,
  INCIDENT_IDEMPOTENCY_MODEL,
  INCIDENT_MODEL,
  INCIDENT_TICKET_DRAFT_MODEL,
  IncidentEventCounterSchema,
  IncidentEventSchema,
  IncidentIdempotencySchema,
  IncidentSchema,
  IncidentTicketDraftSchema,
} from './infrastructure/mongodb/incident.schema';
import {
  AI_CHAT_RUN_MODEL,
  AI_CHAT_SESSION_MODEL,
  AiChatRunSchema,
  AiChatSessionSchema,
} from './infrastructure/mongodb/ai-chat.schema';
import { MongoAiChatStore } from './infrastructure/mongodb/mongo-ai-chat.store';
import { IncidentTicketLinksAdapter } from './infrastructure/mongodb/incident-ticket-links.adapter';
import { MongoIncidentStore } from './infrastructure/mongodb/mongo-incident.store';
import { RestateInvestigationSignalAdapter } from './infrastructure/restate/restate-investigation-signal.adapter';
import { AiChatController } from './presentation/ai-chat.controller';
import { IncidentsController } from './presentation/incidents.controller';
import { SreInternalReadController } from './presentation/sre-internal-read.controller';
import { IncidentInvestigationIngressService } from './presentation/restate/incident-investigation-ingress.service';
import { IncidentInvestigationWorkflow } from './presentation/restate/incident-investigation.workflow';
import { SreAgentTokenGuard } from './presentation/sre-agent-token.guard';

@Module({
  imports: [
    AssetTopologyModule,
    MongooseModule.forFeature([
      { name: INCIDENT_MODEL, schema: IncidentSchema },
      { name: INCIDENT_TICKET_DRAFT_MODEL, schema: IncidentTicketDraftSchema },
      { name: INCIDENT_EVENT_MODEL, schema: IncidentEventSchema },
      {
        name: INCIDENT_EVENT_COUNTER_MODEL,
        schema: IncidentEventCounterSchema,
      },
      { name: INCIDENT_IDEMPOTENCY_MODEL, schema: IncidentIdempotencySchema },
      { name: AI_CHAT_SESSION_MODEL, schema: AiChatSessionSchema },
      { name: AI_CHAT_RUN_MODEL, schema: AiChatRunSchema },
    ]),
  ],
  controllers: [
    IncidentsController,
    AiChatController,
    SreInternalReadController,
  ],
  providers: [
    MongoIncidentStore,
    { provide: INCIDENT_STORE, useExisting: MongoIncidentStore },
    MongoAiChatStore,
    { provide: AI_CHAT_STORE, useExisting: MongoAiChatStore },
    AiChatService,
    { provide: INCIDENT_CLOCK, useValue: () => new Date() },
    { provide: INCIDENT_ID_GENERATOR, useValue: randomUUID },
    DeterministicNoOpAdjudicator,
    {
      provide: PAIRWISE_ADJUDICATOR_PORT,
      useExisting: DeterministicNoOpAdjudicator,
    },
    IncidentEventBusService,
    CorrelateAlertUseCase,
    {
      provide: INCIDENT_ALERT_CORRELATOR_PORT,
      useExisting: CorrelateAlertUseCase,
    },
    IncidentLifecycleUseCases,
    {
      provide: INCIDENT_LIFECYCLE_COMMANDS_PORT,
      useExisting: IncidentLifecycleUseCases,
    },
    InvestigationContextBuilder,
    HttpSreAgentDispatchAdapter,
    {
      provide: SRE_AGENT_DISPATCH_PORT,
      useExisting: HttpSreAgentDispatchAdapter,
    },
    RestateInvestigationSignalAdapter,
    {
      provide: INVESTIGATION_WORKFLOW_SIGNAL_PORT,
      useExisting: RestateInvestigationSignalAdapter,
    },
    InvestigationDispatchConsumer,
    IncidentInvestigationIngressService,
    IncidentInvestigationWorkflow,
    FeedbackOutboxNatsConsumer,
    IncidentTicketLinksAdapter,
    {
      provide: INCIDENT_TICKET_LINKS_PORT,
      useExisting: IncidentTicketLinksAdapter,
    },
    SreAgentTokenGuard,
  ],
  exports: [
    INCIDENT_ALERT_CORRELATOR_PORT,
    INCIDENT_LIFECYCLE_COMMANDS_PORT,
    INCIDENT_TICKET_LINKS_PORT,
    PAIRWISE_ADJUDICATOR_PORT,
    InvestigationContextBuilder,
    InvestigationDispatchConsumer,
    IncidentInvestigationIngressService,
    IncidentInvestigationWorkflow,
    FeedbackOutboxNatsConsumer,
    SRE_AGENT_DISPATCH_PORT,
    INVESTIGATION_WORKFLOW_SIGNAL_PORT,
    IncidentTicketLinksAdapter,
  ],
})
export class IncidentsModule {}

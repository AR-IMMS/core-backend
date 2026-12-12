import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { AssetTopologyModule } from '@modules/asset-topology/asset-topology.module';
import {
  INCIDENT_ALERT_CORRELATOR_PORT,
  INCIDENT_LIFECYCLE_COMMANDS_PORT,
  PAIRWISE_ADJUDICATOR_PORT,
} from './contracts';
import { CorrelateAlertUseCase } from './application/correlate-alert.use-case';
import { DeterministicNoOpAdjudicator } from './application/deterministic-noop.adjudicator';
import { IncidentEventBusService } from './application/incident-event-bus.service';
import { IncidentLifecycleUseCases } from './application/incident-lifecycle.use-cases';
import {
  INCIDENT_CLOCK,
  INCIDENT_ID_GENERATOR,
  INCIDENT_STORE,
} from './application/incident-store.token';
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
import { IncidentTicketLinksAdapter } from './infrastructure/mongodb/incident-ticket-links.adapter';
import { MongoIncidentStore } from './infrastructure/mongodb/mongo-incident.store';
import { IncidentsController } from './presentation/incidents.controller';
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
    ]),
  ],
  controllers: [IncidentsController],
  providers: [
    MongoIncidentStore,
    { provide: INCIDENT_STORE, useExisting: MongoIncidentStore },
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
    IncidentTicketLinksAdapter,
    SreAgentTokenGuard,
  ],
  exports: [
    INCIDENT_ALERT_CORRELATOR_PORT,
    INCIDENT_LIFECYCLE_COMMANDS_PORT,
    PAIRWISE_ADJUDICATOR_PORT,
    IncidentTicketLinksAdapter,
  ],
})
export class IncidentsModule {}

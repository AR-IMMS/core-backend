import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { AssetTopologyModule } from '@modules/asset-topology/asset-topology.module';
import { MaintenanceModule } from '@modules/maintenance/maintenance.module';
import { MonitoringModule } from '@modules/monitoring/monitoring.module';
import { ChangeFreezeUseCases } from './application/change-freeze.use-cases';
import { MaintenanceWindowUseCases } from './application/maintenance-window.use-cases';
import { PmScheduleUseCases } from './application/pm-schedule.use-cases';
import { ScheduleProposalUseCases } from './application/schedule-proposal.use-cases';
import { SchedulingPolicyUseCases } from './application/scheduling-policy.use-cases';
import { SchedulingWindowQueriesAdapter } from './application/scheduling-window-queries.adapter';
import {
  SCHEDULING_AGENT_DISPATCH_PORT,
  SCHEDULING_CLOCK,
  SCHEDULING_DC_TIMEZONE_TOKEN,
  SCHEDULING_ID_GENERATOR,
  SCHEDULING_STORE,
  SCHEDULING_WORKFLOW_SIGNAL_PORT,
} from './application/scheduling.tokens';
import { SCHEDULING_WINDOW_QUERIES_PORT } from './contracts';
import { HttpSchedulingAgentDispatcher } from './infrastructure/http/http-scheduling-agent.dispatcher';
import { MongoSchedulingStore } from './infrastructure/mongodb/mongo-scheduling.store';
import {
  SCHEDULING_CHANGE_FREEZE_MODEL,
  SCHEDULING_IDEMPOTENCY_MODEL,
  SCHEDULING_PM_OCCURRENCE_MODEL,
  SCHEDULING_PM_SCHEDULE_MODEL,
  SCHEDULING_POLICY_MODEL,
  SCHEDULING_PROPOSAL_MODEL,
  SCHEDULING_WINDOW_MODEL,
  SchedulingChangeFreezeSchema,
  SchedulingIdempotencySchema,
  SchedulingMaintenanceWindowSchema,
  SchedulingPmOccurrenceSchema,
  SchedulingPmScheduleSchema,
  SchedulingPolicySchema,
  SchedulingProposalSchema,
} from './infrastructure/mongodb/scheduling.schemas';
import { RestateSchedulingSignalAdapter } from './infrastructure/restate/restate-scheduling-signal.adapter';
import { ChangeFreezeController } from './presentation/change-freeze.controller';
import { MaintenanceWindowController } from './presentation/maintenance-window.controller';
import { PmScheduleController } from './presentation/pm-schedule.controller';
import { MaintenanceWindowWorkflow } from './presentation/restate/maintenance-window.workflow';
import { PmScheduleWorkflow } from './presentation/restate/pm-schedule.workflow';
import { ProactiveSchedulingScanWorkflow } from './presentation/restate/proactive-scheduling-scan.workflow';
import { SchedulingOrchestrationIngressService } from './presentation/restate/scheduling-orchestration-ingress.service';
import { ScheduleProposalController } from './presentation/schedule-proposal.controller';
import { SchedulingAgentTokenGuard } from './presentation/scheduling-agent-token.guard';
import { SchedulingPolicyController } from './presentation/scheduling-policy.controller';
import { SchedulingSreReadController } from './presentation/scheduling-sre-read.controller';

@Module({
  imports: [
    AssetTopologyModule,
    MonitoringModule,
    MaintenanceModule,
    MongooseModule.forFeature([
      { name: SCHEDULING_POLICY_MODEL, schema: SchedulingPolicySchema },
      {
        name: SCHEDULING_CHANGE_FREEZE_MODEL,
        schema: SchedulingChangeFreezeSchema,
      },
      {
        name: SCHEDULING_WINDOW_MODEL,
        schema: SchedulingMaintenanceWindowSchema,
      },
      {
        name: SCHEDULING_PM_SCHEDULE_MODEL,
        schema: SchedulingPmScheduleSchema,
      },
      {
        name: SCHEDULING_PM_OCCURRENCE_MODEL,
        schema: SchedulingPmOccurrenceSchema,
      },
      { name: SCHEDULING_PROPOSAL_MODEL, schema: SchedulingProposalSchema },
      {
        name: SCHEDULING_IDEMPOTENCY_MODEL,
        schema: SchedulingIdempotencySchema,
      },
    ]),
  ],
  controllers: [
    SchedulingPolicyController,
    ChangeFreezeController,
    MaintenanceWindowController,
    PmScheduleController,
    ScheduleProposalController,
    SchedulingSreReadController,
  ],
  providers: [
    MongoSchedulingStore,
    { provide: SCHEDULING_STORE, useExisting: MongoSchedulingStore },
    { provide: SCHEDULING_CLOCK, useValue: () => new Date() },
    { provide: SCHEDULING_ID_GENERATOR, useValue: randomUUID },
    {
      provide: SCHEDULING_DC_TIMEZONE_TOKEN,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        config.get<string>('SCHEDULING_DC_TIMEZONE') ?? 'Asia/Ho_Chi_Minh',
    },
    HttpSchedulingAgentDispatcher,
    {
      provide: SCHEDULING_AGENT_DISPATCH_PORT,
      useExisting: HttpSchedulingAgentDispatcher,
    },
    RestateSchedulingSignalAdapter,
    {
      provide: SCHEDULING_WORKFLOW_SIGNAL_PORT,
      useExisting: RestateSchedulingSignalAdapter,
    },
    SchedulingPolicyUseCases,
    ChangeFreezeUseCases,
    MaintenanceWindowUseCases,
    ScheduleProposalUseCases,
    PmScheduleUseCases,
    SchedulingWindowQueriesAdapter,
    {
      provide: SCHEDULING_WINDOW_QUERIES_PORT,
      useExisting: SchedulingWindowQueriesAdapter,
    },
    SchedulingAgentTokenGuard,
    SchedulingOrchestrationIngressService,
    MaintenanceWindowWorkflow,
    PmScheduleWorkflow,
    ProactiveSchedulingScanWorkflow,
  ],
  exports: [
    SCHEDULING_WINDOW_QUERIES_PORT,
    SchedulingOrchestrationIngressService,
    MaintenanceWindowWorkflow,
    PmScheduleWorkflow,
    ProactiveSchedulingScanWorkflow,
  ],
})
export class SchedulingModule {}

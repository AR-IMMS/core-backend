import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { AssetTopologyModule } from '@modules/asset-topology/asset-topology.module';
import { IncidentsModule } from '@modules/incidents/incidents.module';
import { MAINTENANCE_ASSET_LOCK_QUERIES_PORT } from '@modules/asset-topology';
import {
  MAINTENANCE_ACTIVITY_COMMANDS_PORT,
  MAINTENANCE_TICKET_LINKS_PORT,
} from './contracts';
import { MaintenanceActivityCommandsAdapter } from './application/maintenance-activity-commands.adapter';
import { MaintenanceActivityUseCases } from './application/maintenance-activity.use-cases';
import {
  MAINTENANCE_CLOCK,
  MAINTENANCE_ID_GENERATOR,
  MAINTENANCE_STORE,
} from './application/maintenance-store.token';
import {
  MAINTENANCE_ACTIVITY_MODEL,
  MAINTENANCE_IDEMPOTENCY_MODEL,
  MaintenanceActivitySchema,
  MaintenanceIdempotencySchema,
} from './infrastructure/mongodb/maintenance-activity.schema';
import { MaintenanceTicketLinksAdapter } from './infrastructure/mongodb/maintenance-ticket-links.adapter';
import { MongoMaintenanceStore } from './infrastructure/mongodb/mongo-maintenance.store';
import { MaintenanceController } from './presentation/maintenance.controller';
import { MaintenanceSreReadController } from './presentation/maintenance-sre-read.controller';
import { MaintenanceSreTokenGuard } from './presentation/maintenance-sre-token.guard';

@Module({
  imports: [
    AssetTopologyModule,
    IncidentsModule,
    MongooseModule.forFeature([
      {
        name: MAINTENANCE_ACTIVITY_MODEL,
        schema: MaintenanceActivitySchema,
      },
      {
        name: MAINTENANCE_IDEMPOTENCY_MODEL,
        schema: MaintenanceIdempotencySchema,
      },
    ]),
  ],
  controllers: [MaintenanceController, MaintenanceSreReadController],
  providers: [
    MongoMaintenanceStore,
    { provide: MAINTENANCE_STORE, useExisting: MongoMaintenanceStore },
    {
      provide: MAINTENANCE_ASSET_LOCK_QUERIES_PORT,
      useExisting: MongoMaintenanceStore,
    },
    { provide: MAINTENANCE_CLOCK, useValue: () => new Date() },
    { provide: MAINTENANCE_ID_GENERATOR, useValue: randomUUID },
    MaintenanceActivityUseCases,
    MaintenanceSreTokenGuard,
    MaintenanceActivityCommandsAdapter,
    {
      provide: MAINTENANCE_ACTIVITY_COMMANDS_PORT,
      useExisting: MaintenanceActivityCommandsAdapter,
    },
    MaintenanceTicketLinksAdapter,
    {
      provide: MAINTENANCE_TICKET_LINKS_PORT,
      useExisting: MaintenanceTicketLinksAdapter,
    },
  ],
  exports: [
    MAINTENANCE_ACTIVITY_COMMANDS_PORT,
    MAINTENANCE_TICKET_LINKS_PORT,
    MAINTENANCE_ASSET_LOCK_QUERIES_PORT,
  ],
})
export class MaintenanceModule {}

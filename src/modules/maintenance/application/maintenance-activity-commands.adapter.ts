import { Injectable } from '@nestjs/common';
import type {
  CreateScheduledMaintenanceActivityInputV1,
  MaintenanceActivityCommandsPort,
  MaintenanceActivitySummaryV1,
  MaintenanceCommandActorV1,
} from '../contracts';
import { MaintenanceActivityUseCases } from './maintenance-activity.use-cases';

@Injectable()
export class MaintenanceActivityCommandsAdapter implements MaintenanceActivityCommandsPort {
  constructor(private readonly useCases: MaintenanceActivityUseCases) {}

  async createScheduledActivity(
    input: CreateScheduledMaintenanceActivityInputV1,
    actor: MaintenanceCommandActorV1,
    idempotencyKey?: string,
  ): Promise<MaintenanceActivitySummaryV1> {
    const created = await this.useCases.create(input, actor, idempotencyKey);
    return {
      schema_version: '1.0',
      activity_id: created.activity_id,
      ticket_id: created.ticket_id,
      incident_id: created.incident_id,
      status: created.status,
      schedule_id: created.schedule_id,
      occurrence_id: created.occurrence_id,
      maintenance_window_id: created.maintenance_window_id,
      scheduled_start_at_utc: created.scheduled_start_at_utc,
      scheduled_end_at_utc: created.scheduled_end_at_utc,
      due_at_utc: created.due_at_utc,
      created_at_utc: created.created_at,
    };
  }
}

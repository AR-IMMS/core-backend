import { Inject, Injectable } from '@nestjs/common';
import type { MaintenanceTicketLinksPort } from '../../contracts/v1/maintenance-activity.v1';
import type { MaintenanceStorePort } from '../../application/maintenance-store.port';
import { MAINTENANCE_STORE } from '../../application/maintenance-store.token';

@Injectable()
export class MaintenanceTicketLinksAdapter implements MaintenanceTicketLinksPort {
  constructor(
    @Inject(MAINTENANCE_STORE) private readonly store: MaintenanceStorePort,
  ) {}

  async maintenanceActivitySummary(
    _actor: string,
    activityId: string,
    ticketId: number,
  ) {
    const activity = await this.store.findById(activityId);
    if (!activity || activity.ticketId !== ticketId) return null;
    return {
      id: activity.activityId,
      title: activity.title,
      status: activity.status,
      scheduled_start_at: activity.scheduledStartAtUtc?.toISOString() ?? null,
    };
  }

  async maintenanceActivity(
    _actor: string,
    activityId: string,
    ticketId: number,
  ): Promise<boolean> {
    const activity = await this.store.findById(activityId);
    if (!activity) {
      return false;
    }
    return activity.ticketId === ticketId;
  }

  async listActivityIdsForTicket(ticketId: number): Promise<readonly string[]> {
    const page = await this.store.list({ ticketId, pageSize: 50 });
    return [...new Set(page.activities.map((a) => a.activityId))].sort();
  }
}

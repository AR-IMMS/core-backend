import { Logger } from '@nestjs/common';
import {
  MAINTENANCE_ACTIVITY_CREATED_EVENT_TYPE,
  MAINTENANCE_ACTIVITY_CREATED_EVENT_VERSION,
  type MaintenanceActivityCreatedFact,
} from '@modules/maintenance';
import type { EventConsumerPort } from '@platform/events';
import type { TicketWorkflow } from './ticket-workflow';

const RETRY_DELAYS_MS = [3_000, 6_000, 12_000] as const;

/**
 * Links newly created Maintenance Activities back onto their parent Ticket
 * without introducing a circular module dependency from Maintenance to Ticket.
 */
export class TicketMaintenanceLinkConsumer implements EventConsumerPort<MaintenanceActivityCreatedFact> {
  private readonly logger = new Logger(TicketMaintenanceLinkConsumer.name);

  readonly consumerId = 'ticket-maintenance-link';
  readonly subscriptions = [
    {
      eventType: MAINTENANCE_ACTIVITY_CREATED_EVENT_TYPE,
      eventVersion: MAINTENANCE_ACTIVITY_CREATED_EVENT_VERSION,
    },
  ] as const;
  readonly retryPolicy = { maxAttempts: 4, retryDelaysMs: RETRY_DELAYS_MS };

  constructor(private readonly workflow: TicketWorkflow) {}

  async handle(fact: MaintenanceActivityCreatedFact): Promise<void> {
    if (
      fact.event_type !== MAINTENANCE_ACTIVITY_CREATED_EVENT_TYPE ||
      fact.event_version !== MAINTENANCE_ACTIVITY_CREATED_EVENT_VERSION
    ) {
      throw new TypeError(
        `TicketMaintenanceLinkConsumer only accepts ${MAINTENANCE_ACTIVITY_CREATED_EVENT_TYPE} v1`,
      );
    }

    const { activity_id, ticket_id, actor_id } = fact.payload;
    try {
      await this.workflow.linkMaintenanceActivity(
        {
          actor: actor_id,
          key: `maint-link:${activity_id}:${ticket_id}`,
        },
        ticket_id,
        activity_id,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Maintenance link failed activity=${activity_id} ticket=${ticket_id}; will retry: ${msg}`,
      );
      throw error;
    }
  }
}

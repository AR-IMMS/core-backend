import { Logger } from '@nestjs/common';
import {
  USER_LIFECYCLE_CHANGED_EVENT_TYPE,
  USER_LIFECYCLE_CHANGED_EVENT_VERSION,
  type UserLifecycleChangedFact,
} from '@modules/iam';
import type { EventConsumerPort } from '@platform/events';
import type { TicketIdentitySyncService } from './ticket-identity-sync.service';

const RETRY_DELAYS_MS = [3_000, 6_000, 12_000] as const;

/** Asynchronous outbox consumer that keeps Zammad + Ticket identity mappings aligned with IAM lifecycle changes. */
export class TicketIdentitySyncConsumer implements EventConsumerPort<UserLifecycleChangedFact> {
  private readonly logger = new Logger(TicketIdentitySyncConsumer.name);

  readonly consumerId = 'ticket-identity-sync';
  readonly subscriptions = [
    {
      eventType: USER_LIFECYCLE_CHANGED_EVENT_TYPE,
      eventVersion: USER_LIFECYCLE_CHANGED_EVENT_VERSION,
    },
  ] as const;
  readonly retryPolicy = { maxAttempts: 4, retryDelaysMs: RETRY_DELAYS_MS };

  constructor(private readonly syncService: TicketIdentitySyncService) {}

  async handle(fact: UserLifecycleChangedFact): Promise<void> {
    if (
      fact.event_type !== USER_LIFECYCLE_CHANGED_EVENT_TYPE ||
      fact.event_version !== USER_LIFECYCLE_CHANGED_EVENT_VERSION
    ) {
      throw Object.assign(new Error('Unsupported user lifecycle fact'), {
        code: 'TICKET_SYNC_FACT_UNSUPPORTED',
      });
    }

    const p = fact.payload;
    try {
      await this.syncService.syncUser(
        {
          userId: p.user_id,
          email: p.email,
          username: p.username,
          displayName: p.display_name,
          role: p.role,
          status: p.status,
        },
        {
          actorUserId: `iam-event:${fact.event_id}`,
          approvalReference: `iam-lifecycle:${p.reason}:${fact.event_id}`,
        },
      );
    } catch (error) {
      const code =
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        typeof error.code === 'string'
          ? error.code
          : 'SYNC_ERROR';
      this.logger.warn(
        `Ticket identity sync failed for user ${p.user_id} (${p.reason}): ${code}`,
      );
      throw error;
    }
  }
}

import {
  USER_LIFECYCLE_CHANGED_EVENT_TYPE,
  USER_LIFECYCLE_CHANGED_EVENT_VERSION,
  type UserLifecycleChangedFact,
} from '@modules/iam';
import { TicketIdentitySyncConsumer } from './ticket-identity-sync.consumer';
import type { TicketIdentitySyncService } from './ticket-identity-sync.service';

describe('TicketIdentitySyncConsumer', () => {
  it('forwards valid iam.user.lifecycle_changed facts to TicketIdentitySyncService', async () => {
    const syncUser = jest.fn().mockResolvedValue({
      userId: 'user-1',
      action: 'created',
      status: 'ACTIVE',
      zammadUserId: 11,
    });
    const consumer = new TicketIdentitySyncConsumer({
      syncUser,
    } as unknown as TicketIdentitySyncService);

    const fact: UserLifecycleChangedFact = {
      event_id: 'evt-1',
      event_type: USER_LIFECYCLE_CHANGED_EVENT_TYPE,
      event_version: USER_LIFECYCLE_CHANGED_EVENT_VERSION,
      producer: 'iam',
      occurred_at: '2026-12-12T06:00:00.000Z',
      resource: { type: 'iam.user', id: 'user-1', sequence: 1 },
      payload: {
        user_id: 'user-1',
        email: 'op@example.test',
        username: 'op1',
        display_name: 'Operator One',
        role: 'OPERATOR',
        status: 'ACTIVE',
        reason: 'created',
      },
      context: {},
    };

    await consumer.handle(fact);

    expect(syncUser).toHaveBeenCalledWith(
      {
        userId: 'user-1',
        email: 'op@example.test',
        username: 'op1',
        displayName: 'Operator One',
        role: 'OPERATOR',
        status: 'ACTIVE',
      },
      {
        actorUserId: 'iam-event:evt-1',
        approvalReference: 'iam-lifecycle:created:evt-1',
      },
    );
  });

  it('rethrows downstream errors so outbox relay retries delivery cleanly', async () => {
    const err = Object.assign(new Error('Zammad down'), {
      code: 'UPSTREAM_UNAVAILABLE',
    });
    const consumer = new TicketIdentitySyncConsumer({
      syncUser: jest.fn().mockRejectedValue(err),
    } as unknown as TicketIdentitySyncService);

    const fact: UserLifecycleChangedFact = {
      event_id: 'evt-2',
      event_type: USER_LIFECYCLE_CHANGED_EVENT_TYPE,
      event_version: USER_LIFECYCLE_CHANGED_EVENT_VERSION,
      producer: 'iam',
      occurred_at: '2026-12-12T06:00:00.000Z',
      resource: { type: 'iam.user', id: 'user-2', sequence: 1 },
      payload: {
        user_id: 'user-2',
        email: 'tech@example.test',
        username: 'tech1',
        display_name: null,
        role: 'TECHNICIAN',
        status: 'ACTIVE',
        reason: 'created',
      },
      context: {},
    };

    await expect(consumer.handle(fact)).rejects.toThrow('Zammad down');
  });
});

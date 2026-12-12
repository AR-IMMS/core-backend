import type { TicketIdentitySyncService } from '../application/ticket-identity-sync.service';
import { TicketIdentityAdminController } from './ticket-identity-admin.controller';
import type { TicketActorDto } from './ticket.controller';

describe('TicketIdentityAdminController', () => {
  it('syncs one user and formats snake_case response fields', async () => {
    const resyncUser = jest.fn().mockResolvedValue({
      userId: '550e8400-e29b-41d4-a716-446655440000',
      action: 'created',
      status: 'ACTIVE',
      zammadUserId: 19,
    });
    const backfillEligibleUsers = jest.fn().mockResolvedValue({
      total: 2,
      created: 1,
      reactivated: 0,
      unchanged: 1,
      failed: 0,
      failures: [],
    });

    const controller = new TicketIdentityAdminController({
      resyncUser,
      backfillEligibleUsers,
    } as unknown as TicketIdentitySyncService);

    const actor: TicketActorDto = { userId: 'admin-1' };
    const single = await controller.resyncUser(actor, {
      user_id: '550e8400-e29b-41d4-a716-446655440000',
    });
    expect(single).toEqual({
      user_id: '550e8400-e29b-41d4-a716-446655440000',
      action: 'created',
      status: 'ACTIVE',
      zammad_user_id: 19,
    });
    expect(resyncUser).toHaveBeenCalledWith(
      '550e8400-e29b-41d4-a716-446655440000',
      'admin-1',
    );

    const bulk = await controller.backfill(actor);
    expect(bulk).toEqual({
      total: 2,
      created: 1,
      reactivated: 0,
      unchanged: 1,
      failed: 0,
      failures: [],
    });
    expect(backfillEligibleUsers).toHaveBeenCalledWith('admin-1');
  });
});

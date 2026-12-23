import type {
  OutboxWriterPort,
  UnitOfWorkContext,
  UnitOfWorkPort,
} from '@platform/events';
import { FleetNotFoundError } from '../../ports/fleet/fleet-errors';
import { CancelFleetInvitationUseCase } from '../cancel-fleet-invitation.use-case';

describe('CancelFleetInvitationUseCase', () => {
  const actor = { actorId: 'user-1', requestId: 'req-cancel-1' };
  const fleetInvitations = {
    create: jest.fn(),
    cancel: jest.fn(),
    list: jest.fn(),
  };
  const ctx = {} as UnitOfWorkContext;
  const unitOfWork = {
    run: jest.fn((work: (c: UnitOfWorkContext) => Promise<unknown>) =>
      work(ctx),
    ),
  };
  const appended: unknown[] = [];
  const outbox: OutboxWriterPort = {
    append: jest.fn((fact: unknown) => {
      appended.push(fact);
      return Promise.resolve();
    }),
  };
  const useCase = new CancelFleetInvitationUseCase(
    fleetInvitations,
    unitOfWork as unknown as UnitOfWorkPort,
    outbox,
    () => new Date('2026-12-13T00:00:00.000Z'),
    () => 'audit-cancel-1',
  );

  beforeEach(() => {
    jest.clearAllMocks();
    appended.length = 0;
    fleetInvitations.cancel.mockResolvedValue(undefined);
  });

  test('calls FleetInvitationPort.cancel and emits an audit fact', async () => {
    await useCase.execute({ invitationId: 'inv-1', actor });
    expect(fleetInvitations.cancel).toHaveBeenCalledWith({
      invitationId: 'inv-1',
      actor,
    });
    expect(appended).toEqual([
      expect.objectContaining({
        event_id: 'audit-cancel-1',
        resource: {
          type: 'agent-management.fleet-invitation',
          id: 'inv-1',
          sequence: 2,
        },
        payload: {
          actor: { type: 'user', id: 'user-1' },
          action: 'agent_management.fleet_invitation.cancelled',
          changes: [{ field: 'invitation_id', after: 'inv-1' }],
        },
      }),
    ]);
  });

  test('propagates Fleet errors without emitting an audit fact', async () => {
    fleetInvitations.cancel.mockRejectedValueOnce(new FleetNotFoundError());
    await expect(
      useCase.execute({ invitationId: 'missing-inv', actor }),
    ).rejects.toBeInstanceOf(FleetNotFoundError);
    expect(appended).toHaveLength(0);
  });
});

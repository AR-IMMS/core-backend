import type { UnitOfWorkContext, UnitOfWorkPort } from '@platform/events';
import { RequestFleetInvitationUseCase } from '../request-fleet-invitation.use-case';
import {
  AgentNodeNotEligibleError,
  AgentNodeNotFoundError,
} from '../errors/node-eligibility.errors';
import { FleetConflictError } from '../../ports/fleet/fleet-errors';

describe('RequestFleetInvitationUseCase', () => {
  const actor = { actorId: 'user-1', requestId: 'request-1' };
  const eligibleNode = {
    getEligibility: jest.fn(),
    serializeEnrollmentEligibility: jest.fn(),
  };
  const fleetBindings = {
    matchesActiveForNode: jest.fn(),
    hasActiveForNode: jest.fn(),
    upsert: jest.fn(),
    findByBindingId: jest.fn(),
    revoke: jest.fn(),
  };
  const fleetInstallations = {
    findById: jest.fn(),
    findActiveByNode: jest.fn(),
  };
  const fleetInvitations = {
    create: jest.fn(),
    cancel: jest.fn(),
    list: jest.fn(),
  };
  const testContext = {} as UnitOfWorkContext;
  const unitOfWork = {
    run: jest.fn((work: (context: UnitOfWorkContext) => Promise<unknown>) =>
      work(testContext),
    ),
  };
  const auditFacts: unknown[] = [];
  const outbox = {
    append: jest.fn((fact: unknown) => {
      auditFacts.push(fact);
      return Promise.resolve();
    }),
  };
  let useCase: RequestFleetInvitationUseCase;

  beforeEach(() => {
    jest.clearAllMocks();
    auditFacts.length = 0;
    eligibleNode.getEligibility.mockResolvedValue({
      exists: true,
      active: true,
      hasActivePlacement: true,
    });
    fleetBindings.hasActiveForNode.mockResolvedValue(false);
    fleetInstallations.findActiveByNode.mockResolvedValue(null);
    fleetInvitations.create.mockResolvedValue({
      invitationId: 'invite-1',
      nodeId: 'node-1',
      status: 'PENDING',
      expiresAt: new Date('2026-11-22T01:00:00Z'),
      invitationToken: 'do-not-store-this-secret',
    });
    useCase = new RequestFleetInvitationUseCase(
      eligibleNode,
      fleetBindings,
      fleetInstallations,
      fleetInvitations,
      unitOfWork as unknown as UnitOfWorkPort,
      outbox,
      () => new Date('2026-11-22T00:00:00Z'),
      () => 'audit-evt-1',
    );
  });

  test('checks Node eligibility + active bindings and passes through to FleetService without operationId', async () => {
    const result = await useCase.execute({
      nodeId: 'node-1',
      idempotencyKey: 'client-key-12345678',
      actor,
    });

    expect(result).toEqual({
      invitationId: 'invite-1',
      nodeId: 'node-1',
      status: 'PENDING',
      expiresAt: new Date('2026-11-22T01:00:00Z'),
      invitationToken: 'do-not-store-this-secret',
    });
    expect(fleetInstallations.findActiveByNode).toHaveBeenCalledWith({
      nodeId: 'node-1',
      actor,
    });
    expect(fleetBindings.hasActiveForNode).toHaveBeenCalledWith('node-1');
    expect(fleetInvitations.create).toHaveBeenCalledWith({
      nodeId: 'node-1',
      idempotencyKey: 'client-key-12345678',
      requestedTtlSeconds: 600,
      actor,
    });
    expect(outbox.append).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(auditFacts[0])).not.toContain(
      'do-not-store-this-secret',
    );
  });

  test('rejects missing, unplaced, or already-bound nodes', async () => {
    eligibleNode.getEligibility.mockResolvedValueOnce({
      exists: false,
      active: false,
      hasActivePlacement: false,
    });
    await expect(
      useCase.execute({
        nodeId: 'node-1',
        idempotencyKey: 'client-key-12345678',
        actor,
      }),
    ).rejects.toBeInstanceOf(AgentNodeNotFoundError);

    eligibleNode.getEligibility.mockResolvedValueOnce({
      exists: true,
      active: true,
      hasActivePlacement: false,
    });
    await expect(
      useCase.execute({
        nodeId: 'node-1',
        idempotencyKey: 'client-key-12345678',
        actor,
      }),
    ).rejects.toBeInstanceOf(AgentNodeNotEligibleError);

    fleetBindings.hasActiveForNode.mockResolvedValueOnce(true);
    await expect(
      useCase.execute({
        nodeId: 'node-1',
        idempotencyKey: 'client-key-12345678',
        actor,
      }),
    ).rejects.toBeInstanceOf(AgentNodeNotEligibleError);

    fleetInstallations.findActiveByNode.mockResolvedValueOnce({
      installationId: 'agent-1',
      nodeId: 'node-1',
      status: 'ACTIVE',
    });
    await expect(
      useCase.execute({
        nodeId: 'node-1',
        idempotencyKey: 'client-key-12345678',
        actor,
      }),
    ).rejects.toBeInstanceOf(AgentNodeNotEligibleError);

    expect(fleetInvitations.create).not.toHaveBeenCalled();
  });

  test('forwards targetAgentId and propagates Fleet conflicts', async () => {
    const targetAgentId = '11111111-1111-4111-8111-111111111111';
    await useCase.execute({
      nodeId: 'node-1',
      targetAgentId,
      idempotencyKey: 'client-key-12345678',
      actor,
    });
    expect(fleetInvitations.create).toHaveBeenCalledWith(
      expect.objectContaining({ targetAgentId }),
    );

    fleetInvitations.create.mockRejectedValueOnce(
      new FleetConflictError('CONFLICT'),
    );
    await expect(
      useCase.execute({
        nodeId: 'node-1',
        idempotencyKey: 'client-key-12345678',
        actor,
      }),
    ).rejects.toBeInstanceOf(FleetConflictError);
  });
});

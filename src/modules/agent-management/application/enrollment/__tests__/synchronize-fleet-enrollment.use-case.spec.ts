import {
  FleetConflictError,
  FleetProtocolError,
} from '../../ports/fleet/fleet-errors';
import { FleetOperationPendingError } from '../errors/fleet-operation-pending.error';
import { SynchronizeFleetEnrollmentUseCase } from '../synchronize-fleet-enrollment.use-case';
import type { OutboxWriterPort, UnitOfWorkPort } from '@platform/events';

describe('SynchronizeFleetEnrollmentUseCase', () => {
  const actor = { actorId: 'sync-user', requestId: 'sync-request' };
  const operation = {
    operationId: 'operation-1',
    idempotencyHash: 'key-hash',
    fingerprint: 'request-fingerprint',
    actorId: 'creator-user',
    nodeId: 'node-1',
    status: 'INVITATION_ISSUED',
    invitationId: 'invitation-1',
  };
  const operations = {
    findByIdempotencyHash: jest.fn(),
    findByInvitationId: jest.fn().mockResolvedValue(operation),
    begin: jest.fn(),
    recordInvitation: jest.fn().mockResolvedValue(undefined),
    markBound: jest.fn().mockResolvedValue(undefined),
    markRevoked: jest.fn(),
  };
  const invitations = {
    create: jest.fn(),
    getByOperation: jest.fn().mockResolvedValue({
      invitationId: 'invitation-1',
      operationId: 'operation-1',
      nodeId: 'node-1',
      status: 'REDEEMED',
      expiresAt: new Date('2026-11-22T01:00:00Z'),
      installationId: 'agent-1',
      fleetBindingId: 'generation-1',
    }),
    cancel: jest.fn(),
  };
  const installations = {
    findActiveByNode: jest.fn(),
    findById: jest.fn().mockResolvedValue({
      installationId: 'agent-1',
      fleetBindingId: 'generation-1',
      nodeId: 'node-1',
      status: 'ACTIVE',
    }),
    closeEnrollmentGate: jest.fn(),
    completeEnrollmentGate: jest.fn(),
    revoke: jest.fn(),
  };
  const node = {
    getEligibility: jest.fn().mockResolvedValue({
      exists: true,
      active: true,
      hasActivePlacement: true,
    }),
    serializeEnrollmentEligibility: jest.fn().mockResolvedValue(true),
  };
  const bindings = {
    matchesActiveForNode: jest.fn(),
    hasActiveForNode: jest.fn().mockResolvedValue(false),
    upsert: jest.fn().mockResolvedValue('CREATED'),
    findByBindingId: jest.fn(),
    revoke: jest.fn(),
  };
  const testContext = {};
  const unitOfWork = {
    run: jest.fn((work: (context: object) => Promise<unknown>) =>
      work(testContext),
    ),
  };
  const auditFacts: { payload: { actor: { type: string; id: string } } }[] = [];
  const outbox = {
    append: jest.fn((fact: (typeof auditFacts)[number]) => {
      auditFacts.push(fact);
      return Promise.resolve();
    }),
  };
  const assetAgentProjection = {
    setActiveAgent: jest.fn().mockResolvedValue(undefined),
    clearActiveAgent: jest.fn().mockResolvedValue(undefined),
  };
  let useCase: SynchronizeFleetEnrollmentUseCase;

  beforeEach(() => {
    jest.clearAllMocks();
    auditFacts.length = 0;
    operations.findByInvitationId.mockResolvedValue({
      ...operation,
      status: 'SYNC_PENDING',
      installationId: 'agent-1',
    });
    operations.recordInvitation.mockResolvedValue(undefined);
    operations.markBound.mockResolvedValue(undefined);
    invitations.getByOperation.mockResolvedValue({
      invitationId: 'invitation-1',
      operationId: 'operation-1',
      nodeId: 'node-1',
      status: 'REDEEMED',
      expiresAt: new Date('2026-11-22T01:00:00Z'),
      installationId: 'agent-1',
      fleetBindingId: 'generation-1',
    });
    installations.findById.mockResolvedValue({
      installationId: 'agent-1',
      fleetBindingId: 'generation-1',
      nodeId: 'node-1',
      status: 'ACTIVE',
    });
    node.getEligibility.mockResolvedValue({
      exists: true,
      active: true,
      hasActivePlacement: true,
      lifecycleState: 'ACTIVE',
    });
    bindings.upsert.mockResolvedValue('CREATED');
    useCase = new SynchronizeFleetEnrollmentUseCase(
      operations,
      invitations,
      installations,
      node,
      bindings,
      unitOfWork as unknown as UnitOfWorkPort,
      outbox as unknown as OutboxWriterPort,
      () => new Date('2026-11-22T00:00:00Z'),
      undefined,
      assetAgentProjection,
    );
  });

  const event = {
    event_id: 'enrollment:invitation-1',
    event_type: 'fleet.enrollment.completed' as const,
    schema_version: 2 as const,
    occurred_at: '2026-12-01T00:00:00Z',
    data: {
      operation_id: 'operation-1',
      invitation_id: 'invitation-1',
      installation_id: 'agent-1',
      node_id: 'node-1',
      fleet_binding_id: 'generation-1',
    },
  };
  test('replays exact BOUND generation without new eligibility or business writes', async () => {
    operations.findByInvitationId.mockResolvedValue({
      ...operation,
      status: 'BOUND',
      installationId: 'agent-1',
      fleetBindingId: 'generation-1',
    });
    bindings.findByBindingId.mockResolvedValue({
      bindingId: 'fleet:invitation-1',
      invitationId: 'invitation-1',
      nodeId: 'node-1',
      installationId: 'agent-1',
      fleetBindingId: 'generation-1',
      status: 'active',
    });
    await expect(useCase.executeEvent(event)).resolves.toEqual({
      outcome: 'BOUND',
    });
    expect(node.getEligibility).not.toHaveBeenCalled();
    expect(bindings.upsert).not.toHaveBeenCalled();
    expect(outbox.append).not.toHaveBeenCalled();
  });
  test('accepts a trusted event using a service audit actor', async () => {
    await expect(useCase.executeEvent(event)).resolves.toEqual({
      outcome: 'BOUND',
    });
    expect(auditFacts[0].payload.actor).toEqual({
      type: 'service',
      id: 'fleet-enrollment',
    });
  });
  test('ignores a historical event for the exact revoked generation', async () => {
    operations.findByInvitationId.mockResolvedValue({
      ...operation,
      status: 'REVOKED',
      installationId: 'agent-1',
      fleetBindingId: 'generation-1',
    });
    await expect(useCase.executeEvent(event)).resolves.toEqual({
      outcome: 'HISTORICAL',
    });
    expect(bindings.upsert).not.toHaveBeenCalled();
    expect(invitations.getByOperation).not.toHaveBeenCalled();
  });
  test('rejects a signed event that differs from authoritative generation', async () => {
    await expect(
      useCase.executeEvent({
        ...event,
        data: { ...event.data, fleet_binding_id: 'wrong-generation' },
      }),
    ).rejects.toBeInstanceOf(FleetConflictError);
    expect(bindings.upsert).not.toHaveBeenCalled();
  });

  test('creates a Core binding only after Fleet confirms an active redeemed installation', async () => {
    await expect(
      useCase.execute({ invitationId: 'invitation-1', actor }),
    ).resolves.toMatchObject({ status: 'BOUND', installationId: 'agent-1' });
    expect(bindings.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        invitationId: 'invitation-1',
        installationId: 'agent-1',
        nodeId: 'node-1',
        fleetBindingId: 'generation-1',
      }),
      testContext,
    );
    expect(operations.markBound).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'operation-1' }),
      testContext,
    );
    expect(assetAgentProjection.setActiveAgent).toHaveBeenCalledWith(
      {
        assetId: 'node-1',
        agentId: 'agent-1',
        bindingGeneration: 'generation-1',
      },
      testContext,
    );
    expect(auditFacts).toHaveLength(1);
    expect(auditFacts[0].payload.actor).toEqual({
      type: 'user',
      id: actor.actorId,
    });
  });

  test('returns pending without creating a binding before Fleet redemption', async () => {
    invitations.getByOperation.mockResolvedValue({
      invitationId: 'invitation-1',
      operationId: 'operation-1',
      nodeId: 'node-1',
      status: 'PENDING',
      expiresAt: new Date('2026-11-22T01:00:00Z'),
      invitationToken: 'should-not-be-returned-by-sync',
    });

    await expect(
      useCase.execute({ invitationId: 'invitation-1', actor }),
    ).resolves.toMatchObject({ status: 'PENDING' });
    expect(bindings.upsert).not.toHaveBeenCalled();
    expect(JSON.stringify(outbox.append.mock.calls)).not.toContain(
      'should-not-be-returned-by-sync',
    );
  });

  test('records redeemed as sync pending before local binding and can retry after Core failure', async () => {
    bindings.upsert.mockRejectedValueOnce(new Error('database unavailable'));

    await expect(
      useCase.execute({ invitationId: 'invitation-1', actor }),
    ).rejects.toBeInstanceOf(FleetOperationPendingError);
    expect(operations.recordInvitation).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'REDEEMED' }),
      testContext,
    );
    expect(operations.markBound).not.toHaveBeenCalled();
    expect(auditFacts).toHaveLength(0);
  });

  test('does not reactivate a previously revoked Core binding', async () => {
    bindings.upsert.mockResolvedValue('REVOKED');

    await expect(
      useCase.execute({ invitationId: 'invitation-1', actor }),
    ).rejects.toBeInstanceOf(FleetConflictError);
    expect(operations.markBound).not.toHaveBeenCalled();
    expect(auditFacts).toHaveLength(0);
  });

  test('rejects a Fleet installation whose Node does not match the invitation', async () => {
    installations.findById.mockResolvedValue({
      installationId: 'agent-1',
      fleetBindingId: 'generation-1',
      nodeId: 'another-node',
      status: 'ACTIVE',
    });

    await expect(
      useCase.execute({ invitationId: 'invitation-1', actor }),
    ).rejects.toBeInstanceOf(FleetProtocolError);
    expect(bindings.upsert).not.toHaveBeenCalled();
  });

  test('rejects a stale invitation after the same installation has a new generation', async () => {
    installations.findById.mockResolvedValue({
      installationId: 'agent-1',
      nodeId: 'node-1',
      status: 'ACTIVE',
      fleetBindingId: 'generation-2',
    });
    await expect(
      useCase.execute({ invitationId: 'invitation-1', actor }),
    ).rejects.toBeInstanceOf(FleetConflictError);
    expect(operations.recordInvitation).not.toHaveBeenCalled();
    expect(bindings.upsert).not.toHaveBeenCalled();
  });

  test('rejects a legacy Fleet response without generation evidence', async () => {
    installations.findById.mockResolvedValue({
      installationId: 'agent-1',
      nodeId: 'node-1',
      status: 'ACTIVE',
    });
    await expect(
      useCase.execute({ invitationId: 'invitation-1', actor }),
    ).rejects.toBeInstanceOf(FleetConflictError);
    expect(bindings.upsert).not.toHaveBeenCalled();
  });

  test('rechecks terminal state inside the transaction before any projection write', async () => {
    operations.findByInvitationId
      .mockResolvedValueOnce(operation)
      .mockResolvedValueOnce({
        ...operation,
        status: 'REVOKED',
        installationId: 'agent-1',
      });
    await expect(
      useCase.execute({ invitationId: 'invitation-1', actor }),
    ).rejects.toBeInstanceOf(FleetConflictError);
    expect(operations.findByInvitationId).toHaveBeenLastCalledWith(
      'invitation-1',
      testContext,
    );
    expect(bindings.upsert).not.toHaveBeenCalled();
  });

  test('does not duplicate the binding audit on a retry after successful sync', async () => {
    bindings.upsert.mockResolvedValue('EXISTS');

    await expect(
      useCase.execute({ invitationId: 'invitation-1', actor }),
    ).resolves.toMatchObject({ status: 'BOUND' });
    expect(auditFacts).toHaveLength(0);
    expect(assetAgentProjection.setActiveAgent).toHaveBeenCalledWith(
      {
        assetId: 'node-1',
        agentId: 'agent-1',
        bindingGeneration: 'generation-1',
      },
      testContext,
    );
  });

  test.each([
    {
      label: 'RETIRED',
      eligibility: {
        exists: true,
        active: false,
        hasActivePlacement: false,
        lifecycleState: 'RETIRED' as const,
      },
    },
    {
      label: 'PURGED',
      eligibility: {
        exists: false,
        active: false,
        hasActivePlacement: false,
        lifecycleState: null,
      },
    },
    {
      label: 'UNMAPPED',
      eligibility: {
        exists: true,
        active: true,
        hasActivePlacement: false,
        lifecycleState: 'ACTIVE' as const,
      },
    },
  ])(
    'triggers zombie self-healing unlink without projecting Asset.agentId when event arrives for $label asset',
    async ({ eligibility }) => {
      node.getEligibility.mockResolvedValue(eligibility);

      const outcome = await useCase.executeEvent(event);

      expect(outcome).toMatchObject({
        outcome: 'SELF_HEAL_UNLINK_REQUIRED',
        bindingId: 'fleet:invitation-1',
        nodeId: 'node-1',
      });
      expect(
        'operationId' in outcome && typeof outcome.operationId === 'string',
      ).toBe(true);
      expect(bindings.upsert).toHaveBeenCalled();
      expect(operations.markBound).toHaveBeenCalled();
      expect(assetAgentProjection.setActiveAgent).not.toHaveBeenCalled();
    },
  );

  test('does not auto-revoke when Asset is in MAINTENANCE during enrollment event', async () => {
    node.getEligibility.mockResolvedValue({
      exists: true,
      active: false,
      hasActivePlacement: true,
      lifecycleState: 'MAINTENANCE',
    });

    await expect(useCase.executeEvent(event)).rejects.toBeInstanceOf(
      FleetConflictError,
    );
    expect(bindings.upsert).not.toHaveBeenCalled();
  });
});

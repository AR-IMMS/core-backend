import type { UnitOfWorkContext, UnitOfWorkPort } from '@platform/events';
import {
  FLEET_AGENT_REVOKED_EVENT_TYPE,
  FLEET_AGENT_REVOKED_EVENT_VERSION,
} from '../../../contracts';
import { FleetNotFoundError } from '../../ports/fleet/fleet-errors';
import { UnlinkAgentBindingUseCase } from '../unlink-agent-binding.use-case';

describe('UnlinkAgentBindingUseCase', () => {
  const ctx = {} as UnitOfWorkContext;
  const unitOfWork = {
    run: jest.fn((work: (c: UnitOfWorkContext) => Promise<unknown>) =>
      work(ctx),
    ),
  };
  const bindings = {
    matchesActiveForNode: jest.fn(),
    hasActiveForNode: jest.fn(),
    findActiveForNode: jest.fn(),
    upsert: jest.fn(),
    findByBindingId: jest.fn(),
    revoke: jest.fn(),
    revokeActive: jest.fn(),
  };
  const outbox = { append: jest.fn() };
  const assetAgentProjection = {
    setActiveAgent: jest.fn(),
    clearActiveAgent: jest.fn(),
    updateHardwareByAgentId: jest.fn().mockResolvedValue(true),
    updateDiscoveryByAgentId: jest.fn().mockResolvedValue(true),
  };
  let seq = 0;
  const useCase = new UnlinkAgentBindingUseCase(
    bindings,
    unitOfWork as unknown as UnitOfWorkPort,
    outbox,
    () => new Date('2026-12-13T00:00:00.000Z'),
    () => `evt-${++seq}`,
    assetAgentProjection,
  );
  const activeBinding = {
    bindingId: 'fleet:inv-1',
    invitationId: 'inv-1',
    installationId: '11111111-1111-4111-8111-111111111111',
    nodeId: 'node-1',
    fleetBindingId: '22222222-2222-4222-8222-222222222222',
    status: 'active' as const,
    createdAt: new Date('2026-12-12T00:00:00.000Z'),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    seq = 0;
    bindings.revokeActive.mockResolvedValue('REVOKED');
    outbox.append.mockResolvedValue(undefined);
    assetAgentProjection.clearActiveAgent.mockResolvedValue(undefined);
  });

  test('executeByBindingId revokes binding, clears asset agent projection, and appends revocation + audit facts', async () => {
    bindings.findByBindingId.mockResolvedValueOnce(activeBinding);

    await useCase.executeByBindingId('fleet:inv-1', {
      actorId: 'admin-1',
      requestId: 'req-1',
    });

    expect(bindings.revokeActive).toHaveBeenCalledWith(
      {
        bindingId: 'fleet:inv-1',
        revokedAt: new Date('2026-12-13T00:00:00.000Z'),
      },
      ctx,
    );
    expect(assetAgentProjection.clearActiveAgent).toHaveBeenCalledWith(
      {
        assetId: 'node-1',
        agentId: activeBinding.installationId,
        bindingGeneration: activeBinding.fleetBindingId,
      },
      ctx,
    );
    expect(outbox.append).toHaveBeenCalledTimes(2);
    expect(outbox.append).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        event_type: FLEET_AGENT_REVOKED_EVENT_TYPE,
        event_version: FLEET_AGENT_REVOKED_EVENT_VERSION,
        payload: {
          binding_id: 'fleet:inv-1',
          agent_id: activeBinding.installationId,
          enrollment_id: activeBinding.fleetBindingId,
          node_id: 'node-1',
          reason: 'MANUAL_UNLINK',
          revoked_by: 'admin-1',
        },
      }),
      ctx,
    );
  });

  test('executeByBindingId emits deterministic agent.revoked SSE event post-commit', async () => {
    const publish = jest.fn().mockResolvedValue(undefined);
    const rtUseCase = new UnlinkAgentBindingUseCase(
      bindings,
      unitOfWork as unknown as UnitOfWorkPort,
      outbox,
      () => new Date('2026-12-13T00:00:00.000Z'),
      () => `evt-${++seq}`,
      assetAgentProjection,
      undefined,
      2_500,
      undefined,
      { publish },
    );
    bindings.findByBindingId.mockResolvedValueOnce(activeBinding);
    await rtUseCase.executeByBindingId('fleet:inv-1', {
      actorId: 'admin-1',
      requestId: 'req-1',
    });
    expect(publish).toHaveBeenCalledWith({
      event_id: 'agent-revoked:evt-1',
      topic: 'fleet.agents',
      type: 'agent.revoked',
      occurred_at: '2026-12-13T00:00:00.000Z',
      entity_id: activeBinding.installationId,
      payload: {
        topic: 'fleet.agents',
        agent_id: activeBinding.installationId,
        node_id: 'node-1',
        status: 'REVOKED',
        reason: 'MANUAL_UNLINK',
        occurred_at: '2026-12-13T00:00:00.000Z',
      },
    });
  });

  test('executeByBindingId is idempotent when already revoked and throws NotFound when missing', async () => {
    bindings.findByBindingId.mockResolvedValueOnce(null);
    await expect(
      useCase.executeByBindingId('fleet:missing', {
        actorId: 'admin-1',
        requestId: 'req-1',
      }),
    ).rejects.toBeInstanceOf(FleetNotFoundError);

    bindings.findByBindingId.mockResolvedValueOnce({
      ...activeBinding,
      status: 'revoked',
    });
    await expect(
      useCase.executeByBindingId('fleet:inv-1', {
        actorId: 'admin-1',
        requestId: 'req-1',
      }),
    ).resolves.toBeUndefined();
    expect(outbox.append).not.toHaveBeenCalled();
  });

  test('revokeNodeAgentInTx emits null-agent revocation outbox fact when node only has potential pending invitations', async () => {
    bindings.findActiveForNode.mockResolvedValueOnce(null);

    const res = await useCase.revokeNodeAgentInTx(
      {
        nodeId: 'node-pending',
        reason: 'ASSET_RETIRED',
        actorId: 'admin-1',
        requestId: 'req-retire',
      },
      ctx,
    );

    expect(res).toEqual({
      hadActiveBinding: false,
      bindingId: null,
      agentId: null,
      enrollmentId: null,
    });
    expect(outbox.append).toHaveBeenCalledWith(
      expect.objectContaining({
        event_type: FLEET_AGENT_REVOKED_EVENT_TYPE,
        event_version: FLEET_AGENT_REVOKED_EVENT_VERSION,
        payload: {
          binding_id: null,
          agent_id: null,
          enrollment_id: null,
          node_id: 'node-pending',
          reason: 'ASSET_RETIRED',
          revoked_by: 'admin-1',
        },
      }),
      ctx,
    );
  });

  test('executeByBindingId invokes best-effort sync Fleet revocation after commit and tolerates failure', async () => {
    const order: string[] = [];
    const fleetRevocations = {
      revokeAgent: jest.fn(() => {
        order.push('sync_revoke');
        return Promise.resolve();
      }),
    };
    const onSyncRevokeError = jest.fn();
    const uow = {
      run: jest.fn(async (work: (c: UnitOfWorkContext) => Promise<unknown>) => {
        const res = await work(ctx);
        order.push('tx_commit');
        return res;
      }),
    };
    const syncUseCase = new UnlinkAgentBindingUseCase(
      bindings,
      uow as unknown as UnitOfWorkPort,
      outbox,
      () => new Date('2026-12-13T00:00:00.000Z'),
      () => `evt-${++seq}`,
      assetAgentProjection,
      fleetRevocations,
      2_500,
      onSyncRevokeError,
    );

    bindings.findByBindingId.mockResolvedValueOnce(activeBinding);
    await syncUseCase.executeByBindingId('fleet:inv-1', {
      actorId: 'admin-1',
      requestId: 'req-sync-ok',
    });
    expect(order).toEqual(['tx_commit', 'sync_revoke']);
    expect(fleetRevocations.revokeAgent).toHaveBeenCalledWith({
      agentId: activeBinding.installationId,
      enrollmentId: activeBinding.fleetBindingId,
      nodeId: 'node-1',
      reason: 'MANUAL_UNLINK',
      actor: { actorId: 'admin-1', requestId: 'req-sync-ok' },
      timeoutMs: 2_500,
      retryable: false,
    });
    expect(onSyncRevokeError).not.toHaveBeenCalled();

    // Already-revoked binding does not trigger sync revocation.
    fleetRevocations.revokeAgent.mockClear();
    bindings.findByBindingId.mockResolvedValueOnce({
      ...activeBinding,
      status: 'revoked',
    });
    await syncUseCase.executeByBindingId('fleet:inv-1', {
      actorId: 'admin-1',
      requestId: 'req-already',
    });
    expect(fleetRevocations.revokeAgent).not.toHaveBeenCalled();

    // Transient sync revocation error is swallowed because outbox event is already committed.
    const syncErr = new Error('timeout');
    fleetRevocations.revokeAgent.mockRejectedValueOnce(syncErr);
    bindings.findByBindingId.mockResolvedValueOnce(activeBinding);
    await expect(
      syncUseCase.executeByBindingId('fleet:inv-1', {
        actorId: 'admin-1',
        requestId: 'req-sync-fail',
      }),
    ).resolves.toBeUndefined();
    expect(onSyncRevokeError).toHaveBeenCalledWith(activeBinding, syncErr);
  });
});

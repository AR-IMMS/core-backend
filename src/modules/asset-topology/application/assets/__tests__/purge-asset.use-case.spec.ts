/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/unbound-method -- Jest mocks are awaited and inspected by assertion helpers. */
import type { OutboxWriterPort, UnitOfWorkPort } from '@platform/events';
import type {
  AgentBindingQueries,
  AgentLifecycleCascadePort,
} from '@modules/agent-management/contracts';
import type { AssetPurgeStorePort } from '../asset-store.port';
import type { AssetPlacementStorePort } from '../../placements/asset-placement-store.port';
import type { QrMappingStorePort } from '../../qr/qr-mapping-store.port';
import type { NodeLifecycleOperationPort } from '../../lifecycle/node-lifecycle-operation.port';
import {
  FleetCascadeUnlinkDisabledError,
  NodeLifecycleCascadeAcceptedError,
} from '../../lifecycle/node-lifecycle.errors';
import { NodeLifecyclePendingError } from '../../lifecycle/node-lifecycle-orchestrator';
import { PurgeAssetUseCase } from '../purge-asset.use-case';

describe('PurgeAssetUseCase', () => {
  const actor = { type: 'user', id: 'admin-1' };
  let assets: jest.Mocked<Pick<AssetPurgeStorePort, 'findById' | 'purge'>>;
  let placements: jest.Mocked<
    Pick<AssetPlacementStorePort, 'findActiveByAsset'>
  >;
  let bindings: jest.Mocked<
    Pick<AgentBindingQueries, 'hasActiveBindingForNode'>
  >;
  let qr: jest.Mocked<Pick<QrMappingStorePort, 'getActiveForTarget'>>;
  let operations: jest.Mocked<Pick<NodeLifecycleOperationPort, 'findPending'>>;
  let outbox: jest.Mocked<OutboxWriterPort>;
  let useCase: PurgeAssetUseCase;

  beforeEach(() => {
    assets = {
      findById: jest.fn().mockResolvedValue({
        id: 'asset-1',
        lifecycleState: 'RETIRED',
      }),
      purge: jest.fn().mockResolvedValue(3),
    };
    placements = { findActiveByAsset: jest.fn().mockResolvedValue(null) };
    bindings = { hasActiveBindingForNode: jest.fn().mockResolvedValue(false) };
    qr = { getActiveForTarget: jest.fn().mockResolvedValue(null) };
    operations = {
      findPending: jest.fn().mockResolvedValue({ items: [], hasMore: false }),
    };
    const uow: UnitOfWorkPort = { run: (work) => work({} as never) };
    outbox = { append: jest.fn(async () => undefined) } as never;
    useCase = new PurgeAssetUseCase(
      assets as never,
      placements as never,
      bindings as never,
      qr as never,
      operations as never,
      uow,
      outbox,
      () => new Date('2026-01-01T00:00:00.000Z'),
      () => 'event-1',
    );
  });

  it('purges an unreferenced Asset and writes an audit fact in the transaction', async () => {
    await useCase.execute('asset-1', actor);

    expect(assets.purge).toHaveBeenCalledWith('asset-1', expect.anything());
    expect(outbox.append).toHaveBeenCalledWith(
      expect.objectContaining({
        resource: { type: 'asset-topology.asset', id: 'asset-1', sequence: 3 },
        payload: {
          actor,
          action: 'asset_topology.asset.purged',
          changes: [{ field: 'deleted', after: true }],
        },
      }),
      expect.anything(),
    );
  });

  it('rejects an Asset with an active placement before deleting it', async () => {
    placements.findActiveByAsset.mockResolvedValue({} as never);

    await expect(useCase.execute('asset-1', actor)).rejects.toMatchObject({
      code: 'ASSET_HAS_ACTIVE_PLACEMENT',
    });
    expect(assets.purge).not.toHaveBeenCalled();
  });

  describe('Fast-Path and Coordinated Cascade', () => {
    const activeBinding = {
      bindingId: 'fleet:inv-1',
      invitationId: 'inv-1',
      installationId: 'agent-1',
      fleetBindingId: 'gen-1',
      source: 'fleet' as const,
    };

    it('uses Fast-Path without calling cascade or lifecycle journal when agentId is null', async () => {
      const findById = jest.fn().mockResolvedValue({
        id: 'asset-1',
        lifecycleState: 'RETIRED',
        agentId: null,
      });
      const begin = jest.fn();
      const cascade: jest.Mocked<AgentLifecycleCascadePort> = {
        isCascadeUnlinkAvailable: jest.fn().mockReturnValue(true),
        executeCascade: jest.fn(),
      };
      const uow: UnitOfWorkPort = { run: (work) => work({} as never) };
      const purgeWithCascade = new PurgeAssetUseCase(
        { findById, purge: assets.purge } as never,
        placements as never,
        {
          hasActiveBindingForNode: jest.fn().mockResolvedValue(false),
          findActiveBindingForNode: jest.fn().mockResolvedValue(null),
        } as never,
        qr as never,
        { findPending: operations.findPending, begin } as never,
        uow,
        outbox,
        () => new Date('2026-01-01T00:00:00.000Z'),
        () => 'op-1',
        cascade,
      );

      await purgeWithCascade.execute('asset-1', actor);

      expect(assets.purge).toHaveBeenCalledTimes(1);
      expect(begin).not.toHaveBeenCalled();
      expect(cascade.executeCascade).not.toHaveBeenCalled();
    });

    it('fails fast before creating journal when FLEET_UNLINK_API_ENABLED is false and Agent is linked', async () => {
      const begin = jest.fn();
      const cascade: jest.Mocked<AgentLifecycleCascadePort> = {
        isCascadeUnlinkAvailable: jest.fn().mockReturnValue(false),
        executeCascade: jest.fn(),
      };
      const uow: UnitOfWorkPort = { run: (work) => work({} as never) };
      const purgeWithCascade = new PurgeAssetUseCase(
        {
          findById: jest.fn().mockResolvedValue({
            id: 'asset-1',
            lifecycleState: 'ACTIVE',
            agentId: 'agent-1',
          }),
          purge: assets.purge,
        } as never,
        placements as never,
        {
          hasActiveBindingForNode: jest.fn().mockResolvedValue(true),
          findActiveBindingForNode: jest.fn().mockResolvedValue(activeBinding),
        } as never,
        qr as never,
        { findPending: operations.findPending, begin } as never,
        uow,
        outbox,
        () => new Date('2026-01-01T00:00:00.000Z'),
        () => 'op-1',
        cascade,
      );

      await expect(
        purgeWithCascade.execute('asset-1', actor),
      ).rejects.toBeInstanceOf(FleetCascadeUnlinkDisabledError);
      expect(begin).not.toHaveBeenCalled();
      expect(cascade.executeCascade).not.toHaveBeenCalled();
    });

    it('validates deterministic QR precondition BEFORE triggering cascade unlink', async () => {
      qr.getActiveForTarget.mockResolvedValue({ id: 'qr-1' } as never);
      const begin = jest.fn();
      const cascade: jest.Mocked<AgentLifecycleCascadePort> = {
        isCascadeUnlinkAvailable: jest.fn().mockReturnValue(true),
        executeCascade: jest.fn(),
      };
      const uow: UnitOfWorkPort = { run: (work) => work({} as never) };
      const purgeWithCascade = new PurgeAssetUseCase(
        {
          findById: jest.fn().mockResolvedValue({
            id: 'asset-1',
            lifecycleState: 'ACTIVE',
            agentId: 'agent-1',
          }),
          purge: assets.purge,
        } as never,
        placements as never,
        {
          hasActiveBindingForNode: jest.fn().mockResolvedValue(true),
          findActiveBindingForNode: jest.fn().mockResolvedValue(activeBinding),
        } as never,
        qr as never,
        { findPending: operations.findPending, begin } as never,
        uow,
        outbox,
        () => new Date('2026-01-01T00:00:00.000Z'),
        () => 'op-1',
        cascade,
      );

      await expect(
        purgeWithCascade.execute('asset-1', actor),
      ).rejects.toMatchObject({ code: 'ASSET_HAS_ACTIVE_QR' });
      expect(begin).not.toHaveBeenCalled();
      expect(cascade.executeCascade).not.toHaveBeenCalled();
    });

    it('falls back to cascade if enrollment raced Fast-Path inside transaction and maps async/hold outcomes', async () => {
      const findById = jest
        .fn()
        .mockResolvedValueOnce({
          id: 'asset-1',
          lifecycleState: 'RETIRED',
          agentId: null,
        })
        .mockResolvedValueOnce({
          id: 'asset-1',
          lifecycleState: 'RETIRED',
          agentId: null,
        })
        .mockResolvedValueOnce({
          id: 'asset-1',
          lifecycleState: 'RETIRED',
          agentId: 'agent-1',
        });
      const begin = jest.fn().mockResolvedValue({
        created: true,
        operation: {
          operationId: 'op-cascade-1',
          nodeId: 'asset-1',
          action: 'PURGE',
          stage: 'PENDING_CASCADE',
          cascadeTarget: activeBinding,
        },
      });
      const cascade: jest.Mocked<AgentLifecycleCascadePort> = {
        isCascadeUnlinkAvailable: jest.fn().mockReturnValue(true),
        executeCascade: jest
          .fn()
          .mockResolvedValueOnce({
            status: 'PENDING',
            operationId: 'op-cascade-1',
            stage: 'PENDING_CASCADE',
          })
          .mockResolvedValueOnce({
            status: 'PENDING',
            operationId: 'op-cascade-1',
            stage: 'RECONCILE_HOLD',
          }),
      };
      const findActiveBindingForNode = jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(activeBinding);
      const uow: UnitOfWorkPort = { run: (work) => work({} as never) };
      const purgeWithCascade = new PurgeAssetUseCase(
        { findById, purge: assets.purge } as never,
        placements as never,
        {
          hasActiveBindingForNode: jest.fn().mockResolvedValue(true),
          findActiveBindingForNode,
        } as never,
        qr as never,
        {
          findPending: operations.findPending,
          begin,
          findById: jest.fn().mockResolvedValue({
            operationId: 'op-cascade-1',
            nodeId: 'asset-1',
            action: 'PURGE',
            stage: 'RECONCILE_HOLD',
            cascadeTarget: activeBinding,
          }),
        } as never,
        uow,
        outbox,
        () => new Date('2026-01-01T00:00:00.000Z'),
        () => 'op-cascade-1',
        cascade,
      );

      await expect(
        purgeWithCascade.execute('asset-1', actor),
      ).rejects.toBeInstanceOf(NodeLifecycleCascadeAcceptedError);
      expect(begin).toHaveBeenCalledTimes(1);

      await expect(
        purgeWithCascade.execute('asset-1', actor, {
          operationId: 'op-cascade-1',
        }),
      ).rejects.toBeInstanceOf(NodeLifecyclePendingError);
    });
  });
});

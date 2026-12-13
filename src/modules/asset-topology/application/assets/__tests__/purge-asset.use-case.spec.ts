/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/unbound-method -- Jest mocks are awaited and inspected by assertion helpers. */
import type { OutboxWriterPort, UnitOfWorkPort } from '@platform/events';
import type { AgentBindingCommands } from '@modules/agent-management/contracts';
import type { AssetPurgeStorePort } from '../asset-store.port';
import type { AssetPlacementStorePort } from '../../placements/asset-placement-store.port';
import type { QrMappingStorePort } from '../../qr/qr-mapping-store.port';
import { PurgeAssetUseCase } from '../purge-asset.use-case';

describe('PurgeAssetUseCase', () => {
  const actor = {
    type: 'user',
    id: 'admin-1',
    context: { request_id: 'req-1' },
  };
  let assets: jest.Mocked<Pick<AssetPurgeStorePort, 'findById' | 'purge'>>;
  let placements: jest.Mocked<
    Pick<AssetPlacementStorePort, 'findActiveByAsset'>
  >;
  let qr: jest.Mocked<Pick<QrMappingStorePort, 'getActiveForTarget'>>;
  let agentBindings: jest.Mocked<AgentBindingCommands>;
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
    qr = { getActiveForTarget: jest.fn().mockResolvedValue(null) };
    agentBindings = {
      revokeNodeAgentInTx: jest.fn().mockResolvedValue({
        hadActiveBinding: true,
        bindingId: 'fleet:inv-1',
        agentId: 'agent-1',
        enrollmentId: 'gen-1',
      }),
    };
    const uow: UnitOfWorkPort = { run: (work) => work({} as never) };
    outbox = { append: jest.fn(async () => undefined) } as never;
    useCase = new PurgeAssetUseCase(
      assets as never,
      placements as never,
      qr as never,
      uow,
      outbox,
      () => new Date('2026-01-01T00:00:00.000Z'),
      () => 'event-1',
      agentBindings,
    );
  });

  it('revokes any active Fleet binding in the same tx, purges the Asset, and writes an audit fact', async () => {
    await useCase.execute('asset-1', actor);

    expect(agentBindings.revokeNodeAgentInTx).toHaveBeenCalledWith(
      {
        nodeId: 'asset-1',
        reason: 'ASSET_PURGED',
        actorId: 'admin-1',
        requestId: 'req-1',
        clearAssetAgentProjection: false,
      },
      expect.anything(),
    );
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

  it('rejects an Asset in maintenance before revoking agent binding or deleting', async () => {
    assets.findById.mockResolvedValue({
      id: 'asset-1',
      lifecycleState: 'MAINTENANCE',
    } as never);

    await expect(useCase.execute('asset-1', actor)).rejects.toMatchObject({
      code: 'ASSET_IN_MAINTENANCE',
    });
    expect(agentBindings.revokeNodeAgentInTx).not.toHaveBeenCalled();
    expect(assets.purge).not.toHaveBeenCalled();
  });

  it('rejects an Asset with an active placement before revoking agent binding or deleting', async () => {
    placements.findActiveByAsset.mockResolvedValue({} as never);

    await expect(useCase.execute('asset-1', actor)).rejects.toMatchObject({
      code: 'ASSET_HAS_ACTIVE_PLACEMENT',
    });
    expect(agentBindings.revokeNodeAgentInTx).not.toHaveBeenCalled();
    expect(assets.purge).not.toHaveBeenCalled();
  });

  it('rejects an Asset with an active QR mapping before revoking agent binding or deleting', async () => {
    qr.getActiveForTarget.mockResolvedValue({ id: 'qr-1' } as never);

    await expect(useCase.execute('asset-1', actor)).rejects.toMatchObject({
      code: 'ASSET_HAS_ACTIVE_QR',
    });
    expect(agentBindings.revokeNodeAgentInTx).not.toHaveBeenCalled();
    expect(assets.purge).not.toHaveBeenCalled();
  });
});

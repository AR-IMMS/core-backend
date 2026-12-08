/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/unbound-method -- Jest mocks are awaited and inspected by assertion helpers. */
import type { OutboxWriterPort, UnitOfWorkPort } from '@platform/events';
import type { AgentBindingQueries } from '@modules/agent-management/contracts';
import type { AssetPurgeStorePort } from '../asset-store.port';
import type { AssetPlacementStorePort } from '../../placements/asset-placement-store.port';
import type { QrMappingStorePort } from '../../qr/qr-mapping-store.port';
import type { NodeLifecycleOperationPort } from '../../lifecycle/node-lifecycle-operation.port';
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
});

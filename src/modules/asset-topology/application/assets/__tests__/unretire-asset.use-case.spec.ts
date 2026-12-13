/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await -- mock UoW and outbox helpers mirror async port contracts. */
import { Asset } from '../../../domain/asset/asset';
import { UnretireAssetUseCase } from '../unretire-asset.use-case';

describe('UnretireAssetUseCase', () => {
  const context = {} as never;
  const actor = { type: 'user', id: 'admin-1' };
  const retiredAsset = Asset.restore({
    id: 'asset-1',
    name: 'Node 01',
    assetTypeId: 'type-node',
    lifecycleState: 'RETIRED',
  });
  const savedFacts: unknown[] = [];
  let assets: { findById: jest.Mock; save: jest.Mock };
  let placements: { findActiveByAsset: jest.Mock };
  let bindings: { hasActiveBindingForNode: jest.Mock };
  let unitOfWork: { run: jest.Mock };
  let useCase: UnretireAssetUseCase;

  beforeEach(() => {
    savedFacts.length = 0;
    assets = {
      findById: jest.fn().mockResolvedValue(retiredAsset),
      save: jest.fn().mockResolvedValue(5),
    };
    placements = { findActiveByAsset: jest.fn().mockResolvedValue(null) };
    bindings = { hasActiveBindingForNode: jest.fn().mockResolvedValue(false) };
    unitOfWork = { run: jest.fn((callback) => callback(context)) };
    useCase = new UnretireAssetUseCase(
      assets as never,
      placements as never,
      bindings as never,
      unitOfWork as never,
      {
        append: jest.fn(async (fact: unknown) => void savedFacts.push(fact)),
      } as never,
      () => new Date('2026-12-08T00:00:00.000Z'),
      () => 'fact-1',
    );
  });

  it('restores the retired Asset and appends one audited lifecycle fact', async () => {
    await useCase.execute('asset-1', actor);

    expect(assets.save).toHaveBeenCalledWith(
      expect.objectContaining({ lifecycleState: 'ACTIVE' }),
      context,
    );
    expect(savedFacts).toHaveLength(1);
    expect(savedFacts[0]).toMatchObject({
      resource: { type: 'asset-topology.asset', id: 'asset-1', sequence: 5 },
      payload: {
        action: 'asset_topology.asset.unretired',
        changes: [
          { field: 'lifecycle_state', before: 'RETIRED', after: 'ACTIVE' },
        ],
      },
    });
  });

  it('rejects restoring an Asset that remains placed', async () => {
    placements.findActiveByAsset.mockResolvedValue({ assetId: 'asset-1' });

    await expect(useCase.execute('asset-1', actor)).rejects.toThrow(
      'Asset must be unmapped before it can be restored',
    );
    expect(assets.save).not.toHaveBeenCalled();
    expect(savedFacts).toHaveLength(0);
  });

  it('rejects restoring an Asset that still has an active Agent binding', async () => {
    bindings.hasActiveBindingForNode.mockResolvedValue(true);

    await expect(useCase.execute('asset-1', actor)).rejects.toThrow(
      'Asset has an active Agent binding',
    );
    expect(assets.save).not.toHaveBeenCalled();
    expect(savedFacts).toHaveLength(0);
  });

  it('rejects unretiring a non-retired Asset', async () => {
    assets.findById.mockResolvedValue(
      Asset.restore({
        id: 'asset-1',
        name: 'Node 01',
        assetTypeId: 'type-node',
        lifecycleState: 'MAINTENANCE',
      }),
    );

    await expect(useCase.execute('asset-1', actor)).rejects.toThrow(
      'Asset must be retired before it can be restored',
    );
    expect(assets.save).not.toHaveBeenCalled();
  });
});

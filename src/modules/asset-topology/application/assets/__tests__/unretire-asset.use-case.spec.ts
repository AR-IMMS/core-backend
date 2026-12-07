/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- lifecycle test doubles cross generic port boundaries. */
/* eslint-disable @typescript-eslint/require-await -- the fake mirrors asynchronous lifecycle callbacks. */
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
  let lifecycleInput: Record<string, (...args: never[]) => unknown> | undefined;
  let lifecycleExecute: jest.Mock;
  let useCase: UnretireAssetUseCase;

  beforeEach(() => {
    savedFacts.length = 0;
    assets = {
      findById: jest.fn().mockResolvedValue(retiredAsset),
      save: jest.fn().mockResolvedValue(5),
    };
    placements = { findActiveByAsset: jest.fn().mockResolvedValue(null) };
    bindings = { hasActiveBindingForNode: jest.fn().mockResolvedValue(false) };
    lifecycleExecute = jest.fn(async (input: never) => {
      lifecycleInput = input as typeof lifecycleInput;
      const operation = {
        operationId: 'op-1',
        gate: { activeBinding: null, previousState: 'CLOSED' },
      };
      await lifecycleInput?.['beforeChange']?.(
        operation as never,
        actor as never,
      );
      await lifecycleInput?.['change']?.(
        context as never,
        operation as never,
        actor as never,
      );
    });
    useCase = new UnretireAssetUseCase(
      assets as never,
      placements as never,
      bindings as never,
      {
        append: jest.fn(async (fact: unknown) => void savedFacts.push(fact)),
      } as never,
      () => new Date('2026-12-08T00:00:00.000Z'),
      () => 'fact-1',
      { execute: lifecycleExecute } as never,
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
    expect(lifecycleInput?.['action']).toBe('UNRETIRE');
    await expect(
      lifecycleInput?.['resolveGateCompletionState']?.(
        context as never,
        {} as never,
        'COMMIT' as never,
      ),
    ).resolves.toBe('CLOSED');
  });

  it('rejects restoring an Asset that remains placed', async () => {
    placements.findActiveByAsset.mockResolvedValue({ assetId: 'asset-1' });

    await expect(useCase.execute('asset-1', actor)).rejects.toThrow(
      'Asset must be unmapped before it can be restored',
    );
    expect(assets.save).not.toHaveBeenCalled();
    expect(savedFacts).toHaveLength(0);
  });

  it('rejects unretiring a non-retired Asset before closing its gate', async () => {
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
    expect(lifecycleExecute).not.toHaveBeenCalled();
    expect(assets.save).not.toHaveBeenCalled();
  });
});

import type {
  AssetReference,
  AssetTopologyBatchQueries,
} from '@modules/asset-topology';
import {
  AssetDisplayNameCache,
  NEGATIVE_NAME_TTL_MS,
  POSITIVE_NAME_TTL_MS,
} from '../asset-display-name.cache';

const UUID_KNOWN = '3766e707-1235-42f1-ac15-0903ab9654b6';
const UUID_MISSING = '99999999-1235-42f1-ac15-0903ab9654b6';

function makeAsset(id: string, name: string): AssetReference {
  return {
    id,
    name,
    assetTypeId: 'NODE',
    lifecycleState: 'ACTIVE',
    currentPlacement: null,
  } as unknown as AssetReference;
}

describe('AssetDisplayNameCache', () => {
  it('batch-resolves asset:<uuid> and serves subsequent lookups from positive cache', async () => {
    let clock = 1_000_000;
    const getAssets = jest
      .fn()
      .mockResolvedValue([makeAsset(UUID_KNOWN, 'LENOVO CHENIEE 01')]);
    const batch: AssetTopologyBatchQueries = { getAssets };
    const cache = new AssetDisplayNameCache(batch, () => clock);

    const first = await cache.resolveTitleTarget(
      `asset:${UUID_KNOWN}`,
      'fallback',
    );
    expect(first).toBe('LENOVO CHENIEE 01');
    expect(getAssets).toHaveBeenCalledTimes(1);
    expect(getAssets).toHaveBeenCalledWith([UUID_KNOWN]);

    clock += POSITIVE_NAME_TTL_MS - 1_000;
    const second = await cache.resolveTitleTarget(
      `asset:${UUID_KNOWN}`,
      'fallback',
    );
    expect(second).toBe('LENOVO CHENIEE 01');
    expect(getAssets).toHaveBeenCalledTimes(1);

    clock += 2_000;
    await cache.resolveTitleTarget(`asset:${UUID_KNOWN}`, 'fallback');
    expect(getAssets).toHaveBeenCalledTimes(2);
  });

  it('negative-caches missing asset:<uuid> for 45s to prevent DB thrashing on alert storms', async () => {
    let clock = 2_000_000;
    const getAssets = jest.fn().mockResolvedValue([]);
    const cache = new AssetDisplayNameCache({ getAssets }, () => clock);

    const first = await cache.resolveTitleTarget(
      `asset:${UUID_MISSING}`,
      'fallback',
    );
    expect(first).toBe(`asset:${UUID_MISSING}`);
    expect(getAssets).toHaveBeenCalledTimes(1);

    clock += NEGATIVE_NAME_TTL_MS - 1_000;
    const second = await cache.resolveTitleTarget(
      `asset:${UUID_MISSING}`,
      'fallback',
    );
    expect(second).toBe(`asset:${UUID_MISSING}`);
    expect(getAssets).toHaveBeenCalledTimes(1);

    clock += 2_000;
    await cache.resolveTitleTarget(`asset:${UUID_MISSING}`, 'fallback');
    expect(getAssets).toHaveBeenCalledTimes(2);
  });

  it('fails safe without negative-caching when batch lookup throws', async () => {
    const getAssets = jest
      .fn()
      .mockRejectedValueOnce(new Error('mongo down'))
      .mockResolvedValueOnce([makeAsset(UUID_KNOWN, 'LENOVO CHENIEE 01')]);
    const cache = new AssetDisplayNameCache({ getAssets });

    const first = await cache.resolveTitleTarget(
      `asset:${UUID_KNOWN}`,
      'fallback',
    );
    expect(first).toBe(`asset:${UUID_KNOWN}`);

    const second = await cache.resolveTitleTarget(
      `asset:${UUID_KNOWN}`,
      'fallback',
    );
    expect(second).toBe('LENOVO CHENIEE 01');
    expect(getAssets).toHaveBeenCalledTimes(2);
  });
});

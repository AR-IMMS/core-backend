import { Inject, Injectable } from '@nestjs/common';
import type {
  AssetId,
  AssetReference,
  RackId,
  AssetTypeId,
  AssetTopologyAssetQueries,
} from '../../contracts';
import type { AssetStorePort } from './asset-store.port';
import type { AssetCatalogStorePort } from './asset-catalog.port';
import { ASSET_STORE } from './asset-store.token';
import { ASSET_CATALOG_STORE } from './asset-store.token';
import type { Asset } from '../../domain/asset/asset';
import type { AssetPlacementStorePort } from '../placements/asset-placement-store.port';
import { ASSET_PLACEMENT_STORE } from '../placements/asset-placement-store.token';
import type {
  AssetCurrentPlacement,
  AssetPlacementHistoryEntry,
} from '../../contracts';

@Injectable()
export class GetAssetUseCase implements AssetTopologyAssetQueries {
  constructor(
    @Inject(ASSET_STORE) private readonly assets: AssetStorePort,
    @Inject(ASSET_PLACEMENT_STORE)
    private readonly placements: AssetPlacementStorePort,
  ) {}

  async execute(assetId: AssetId): Promise<AssetReference | null> {
    const asset = await this.assets.findById(assetId);
    if (!asset) return null;
    const placement = await this.placements.findActiveByAsset(asset.id);
    return toReference(
      asset,
      placement
        ? {
            rackId: placement.rackId as RackId,
            uPosition: placement.uPosition.value,
          }
        : null,
    );
  }

  getAsset(assetId: AssetId): Promise<AssetReference | null> {
    return this.execute(assetId);
  }

  /** Bounded batch composition for consumers such as Fleet Management. */
  async getAssets(ids: readonly AssetId[]): Promise<readonly AssetReference[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    if (unique.length > 50) throw new Error('Asset batch exceeds limit');
    const result = await this.assets.list({
      assetIds: unique,
      limit: unique.length,
    });
    const placements = await this.placements.listActiveByAssetIds(unique);
    const byId = new Map(placements.map((item) => [item.assetId, item]));
    return result.items.map((asset) => {
      const placement = byId.get(asset.id);
      return toReference(
        asset,
        placement
          ? {
              rackId: placement.rackId as RackId,
              uPosition: placement.uPosition.value,
            }
          : null,
      );
    });
  }

  /** Bounded asset ID lookup by case-insensitive name/code search. */
  async searchAssetIdsByName(
    search: string,
    limit = 100,
  ): Promise<readonly string[]> {
    const trimmed = search.trim();
    if (!trimmed) return [];
    const boundedLimit = Math.min(Math.max(limit, 1), 100);
    const result = await this.assets.list({
      search: trimmed,
      limit: boundedLimit,
    });
    return result.items.map((asset) => asset.id);
  }

  async getAgentEnrollmentNodeEligibility(assetId: AssetId) {
    const asset = await this.assets.findById(assetId);
    if (!asset)
      return {
        exists: false,
        active: false,
        hasActivePlacement: false,
        lifecycleState: null,
      };
    const placement = await this.placements.findActiveByAsset(asset.id);
    return {
      exists: true,
      active: asset.lifecycleState === 'ACTIVE',
      hasActivePlacement: placement !== null,
      lifecycleState: asset.lifecycleState,
    };
  }

  async getAssetPlacementHistory(
    assetId: AssetId,
  ): Promise<readonly AssetPlacementHistoryEntry[]> {
    const history = await this.placements.listHistoryByAsset(assetId);
    return history.map((item) => ({
      rackId: item.rackId as RackId,
      uPosition: item.uPosition.value,
      validFrom: item.validFrom.toISOString(),
      validTo: item.validTo?.toISOString() ?? null,
    }));
  }
}

@Injectable()
export class ListAssetsUseCase {
  constructor(
    @Inject(ASSET_STORE) private readonly assets: AssetStorePort,
    @Inject(ASSET_PLACEMENT_STORE)
    private readonly placements: AssetPlacementStorePort,
  ) {}

  async execute(input: {
    readonly pageSize: number;
    readonly afterAssetId?: string;
    readonly assetTypeId?: string;
    readonly lifecycleState?: 'ACTIVE' | 'MAINTENANCE' | 'RETIRED';
    readonly rackId?: string;
    readonly isPlaced?: boolean;
    readonly agentId?: string;
    readonly hasAgent?: boolean;
    readonly search?: string;
  }): Promise<{
    readonly assets: readonly Asset[];
    readonly currentPlacements: ReadonlyMap<string, AssetCurrentPlacement>;
    readonly nextCursorAssetId: string | null;
  }> {
    const assetIds = input.rackId
      ? await this.placements.listActiveAssetIdsByRack(input.rackId)
      : undefined;
    const result = await this.assets.list({
      afterAssetId: input.afterAssetId,
      limit: input.pageSize,
      assetTypeId: input.assetTypeId,
      lifecycleState: input.lifecycleState,
      assetIds,
      isPlaced: input.isPlaced,
      agentId: input.agentId,
      hasAgent: input.hasAgent,
      search: input.search,
    });
    const activePlacements = await this.placements.listActiveByAssetIds(
      result.items.map((item) => item.id),
    );
    const currentPlacements = new Map<string, AssetCurrentPlacement>(
      activePlacements.map((placement) => [
        placement.assetId,
        {
          rackId: placement.rackId as RackId,
          uPosition: placement.uPosition.value,
        },
      ]),
    );
    const last = result.items.at(-1);
    return {
      assets: result.items,
      currentPlacements,
      nextCursorAssetId: result.hasMore && last ? last.id : null,
    };
  }
}

@Injectable()
export class ListAssetModelsUseCase {
  constructor(
    @Inject(ASSET_CATALOG_STORE)
    private readonly catalog: AssetCatalogStorePort,
  ) {}

  execute(assetTypeId?: string) {
    return this.catalog.listModels(assetTypeId);
  }
}

function toReference(
  asset: Asset,
  currentPlacement: AssetCurrentPlacement | null,
): AssetReference {
  return {
    id: asset.id as AssetId,
    name: asset.name,
    assetTypeId: asset.assetTypeId as AssetTypeId,
    lifecycleState: asset.lifecycleState,
    currentPlacement,
    agentId: asset.agentId,
    hardware: asset.hardware ?? null,
    discovery: asset.discovery ?? null,
  };
}

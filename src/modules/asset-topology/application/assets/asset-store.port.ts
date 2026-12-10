import type { UnitOfWorkContext } from '@platform/events';
import type { Asset } from '../../domain/asset/asset';

export interface AssetStorePort {
  findById(assetId: string, context?: UnitOfWorkContext): Promise<Asset | null>;
  save(asset: Asset, context: UnitOfWorkContext): Promise<number>;
  list(input: {
    readonly afterAssetId?: string;
    readonly limit: number;
    readonly assetTypeId?: string;
    readonly lifecycleState?: 'ACTIVE' | 'MAINTENANCE' | 'RETIRED';
    readonly assetIds?: readonly string[];
    readonly isPlaced?: boolean;
    readonly agentId?: string;
    readonly hasAgent?: boolean;
    readonly search?: string;
  }): Promise<{ readonly items: readonly Asset[]; readonly hasMore: boolean }>;
}

export interface AssetPurgeStorePort extends AssetStorePort {
  purge(assetId: string, context: UnitOfWorkContext): Promise<number | null>;
}

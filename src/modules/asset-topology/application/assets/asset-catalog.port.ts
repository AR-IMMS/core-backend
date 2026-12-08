import type { UnitOfWorkContext } from '@platform/events';
import type {
  AssetModelReference,
  AssetTypeReference,
} from '../../domain/asset/asset';

export interface AssetCatalogStorePort {
  findType(
    typeId: string,
    context?: UnitOfWorkContext,
  ): Promise<AssetTypeReference | null>;
  findModel(
    modelId: string,
    context?: UnitOfWorkContext,
  ): Promise<AssetModelReference | null>;
  listModels(assetTypeId?: string): Promise<readonly AssetModelCatalogEntry[]>;
}

export interface AssetModelCatalogEntry {
  readonly id: string;
  readonly assetTypeId: string;
  readonly name: string;
}

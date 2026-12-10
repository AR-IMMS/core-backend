import type { Asset } from '../../domain/asset/asset';
import { assetTypeCodeFromId } from './asset-type-code';

export interface SerializedPlacement {
  readonly rackId: string;
  readonly uPosition: number;
}

export function serializeAsset(
  asset: Asset,
  currentPlacement: SerializedPlacement | null,
) {
  return {
    id: asset.id,
    name: asset.name,
    asset_type: assetTypeCodeFromId(asset.assetTypeId),
    model_id: asset.assetModelId ?? null,
    manufacturer_serial_number: asset.serialNumber ?? null,
    lifecycle_state: asset.lifecycleState,
    agent_id: asset.agentId ?? null,
    current_placement: currentPlacement
      ? {
          rack_id: currentPlacement.rackId,
          u_position: currentPlacement.uPosition,
        }
      : null,
  };
}

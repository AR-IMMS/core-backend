import type {
  Asset,
  AssetDiscoverySnapshot,
  AssetHardwareInfo,
} from '../../domain/asset/asset';
import { assetTypeCodeFromId } from './asset-type-code';

export interface SerializedPlacement {
  readonly rackId: string;
  readonly uPosition: number;
}

export function serializeAssetHardware(
  hardware: AssetHardwareInfo | null | undefined,
) {
  if (!hardware) {
    return null;
  }
  return {
    serial_number: hardware.serialNumber ?? null,
    cpu_arch: hardware.cpuArch ?? null,
    primary_ip: hardware.primaryIp ?? null,
    ip_addresses: [...hardware.ipAddresses],
    os: hardware.os ?? null,
    os_version: hardware.osVersion ?? null,
    vendor: hardware.vendor ?? null,
    hostname: hardware.hostname ?? null,
    observed_at: hardware.observedAt,
  };
}

export function serializeAssetDiscovery(
  discovery: AssetDiscoverySnapshot | null | undefined,
) {
  if (!discovery) {
    return null;
  }
  return {
    docker_access: discovery.dockerAccess,
    detected_stacks: discovery.detectedStacks.map((s) => ({
      stack: s.stack,
      supported: s.supported,
      source: s.source,
      confidence: s.confidence,
      ...(s.name ? { name: s.name } : {}),
      ...(s.image ? { image: s.image } : {}),
      ...(s.containerName ? { container_name: s.containerName } : {}),
      ...(s.endpointHint ? { endpoint_hint: s.endpointHint } : {}),
      ...(s.ports ? { ports: [...s.ports] } : {}),
    })),
    recommended_templates: discovery.recommendedTemplates.map((t) => ({
      template_id: t.templateId,
      name: t.name,
      stack: t.stack,
      signal: t.signal,
    })),
    scanned_at: discovery.scannedAt,
  };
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
    hardware: serializeAssetHardware(asset.hardware),
    discovered_stacks: serializeAssetDiscovery(asset.discovery),
  };
}

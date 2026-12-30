import type { UnitOfWorkContext } from '@platform/events';
import type {
  AssetDiscoverySnapshot,
  AssetHardwareInfo,
} from './asset-topology.contract';

/** Cross-module port for maintaining Asset.agentId projection atomically. */
export const ASSET_TOPOLOGY_AGENT_PROJECTION_PORT = Symbol(
  'ASSET_TOPOLOGY_AGENT_PROJECTION_PORT',
);

export interface AssetAgentProjectionCommands {
  setActiveAgent(
    input: {
      readonly assetId: string;
      readonly agentId: string;
      readonly bindingGeneration: string;
    },
    context: UnitOfWorkContext,
  ): Promise<void>;

  clearActiveAgent(
    input: {
      readonly assetId: string;
      readonly agentId: string;
      readonly bindingGeneration: string;
    },
    context: UnitOfWorkContext,
  ): Promise<void>;

  updateHardwareByAgentId(input: {
    readonly agentId: string;
    readonly hardware: AssetHardwareInfo;
  }): Promise<boolean>;

  updateDiscoveryByAgentId(input: {
    readonly agentId: string;
    readonly discovery: AssetDiscoverySnapshot;
  }): Promise<boolean>;
}

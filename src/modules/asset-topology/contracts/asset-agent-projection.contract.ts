import type { UnitOfWorkContext } from '@platform/events';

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
}

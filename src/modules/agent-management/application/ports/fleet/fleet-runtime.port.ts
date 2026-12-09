import type { FleetActorContext } from './fleet.types';
import type { ComponentRefView } from './fleet-configuration.port';

export interface AgentRuntimeView {
  readonly agent_id: string;
  readonly live: boolean;
  readonly os?: string;
  readonly env?: string;
  readonly service_name?: string;
  readonly service_version?: string;
  readonly host_tags: Readonly<Record<string, string>>;
  readonly advertised_capabilities: readonly string[];
  readonly available_components: {
    readonly hash?: string;
    readonly complete: boolean;
    readonly items: readonly ComponentRefView[];
    readonly reported_at?: string;
  };
}

export interface CheckCompatibilityResult {
  readonly compatible: boolean;
  readonly reason: string;
  readonly missing: readonly ComponentRefView[];
}

export interface FleetRuntimePort {
  getAgentRuntime(
    agentId: string,
    actor: FleetActorContext,
  ): Promise<AgentRuntimeView>;

  checkCompatibility(
    agentId: string,
    requiredComponents: readonly ComponentRefView[],
    actor: FleetActorContext,
  ): Promise<CheckCompatibilityResult>;
}

export const FLEET_RUNTIME_PORT = Symbol('FLEET_RUNTIME_PORT');

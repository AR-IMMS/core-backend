import type { FleetActorContext } from './fleet.types';
import type { ComponentRefView } from './fleet-configuration.port';

export interface DetectedStackView {
  readonly stack: string;
  readonly supported: boolean;
  readonly source: string;
  readonly confidence: string;
  readonly name?: string;
  readonly image?: string;
  readonly container_name?: string;
  readonly endpoint_hint?: string;
  readonly ports?: readonly number[];
}

export interface RecommendedTemplateView {
  readonly template_id: string;
  readonly name: string;
  readonly stack: string;
  readonly signal: string;
}

export interface AgentRuntimeView {
  readonly agent_id: string;
  readonly live: boolean;
  readonly os?: string;
  readonly os_version?: string;
  readonly cpu_arch?: string;
  readonly vendor?: string;
  readonly serial_number?: string;
  readonly primary_ip?: string;
  readonly ip_addresses?: readonly string[];
  readonly hostname?: string;
  readonly env?: string;
  readonly service_name?: string;
  readonly service_version?: string;
  readonly host_tags: Readonly<Record<string, string>>;
  readonly configured_env_keys?: readonly string[];
  readonly advertised_capabilities: readonly string[];
  readonly available_components: {
    readonly hash?: string;
    readonly complete: boolean;
    readonly items: readonly ComponentRefView[];
    readonly reported_at?: string;
  };
  readonly docker_access?: string;
  readonly detected_stacks?: readonly DetectedStackView[];
  readonly discovery_scanned_at?: string;
  readonly recommended_templates?: readonly RecommendedTemplateView[];
  readonly lifecycle_status?: 'ACTIVE' | 'STALE';
  readonly stale_since?: string;
}

export interface CheckCompatibilityResult {
  readonly compatible: boolean;
  readonly reason: string;
  readonly missing: readonly ComponentRefView[];
  readonly missing_env_vars?: readonly string[];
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
    requiredEnvVars?: readonly string[],
  ): Promise<CheckCompatibilityResult>;
}

export const FLEET_RUNTIME_PORT = Symbol('FLEET_RUNTIME_PORT');

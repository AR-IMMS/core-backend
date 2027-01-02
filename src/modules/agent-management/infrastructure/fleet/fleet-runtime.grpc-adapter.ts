import type { OnModuleDestroy } from '@nestjs/common';
import {
  AgentRuntimeServiceClient,
  type CheckCompatibilityResponse,
  type GetAgentRuntimeResponse,
} from '@/generated-fleet/fleet/identity/v1/runtime';
import type { ComponentRefView } from '../../application/ports/fleet/fleet-configuration.port';
import type {
  AgentRuntimeView,
  CheckCompatibilityResult,
  FleetRuntimePort,
} from '../../application/ports/fleet/fleet-runtime.port';
import type { FleetActorContext } from '../../application/ports/fleet/fleet.types';
import { FleetGrpcClient } from './fleet-grpc-client';

export class FleetRuntimeGrpcAdapter
  implements FleetRuntimePort, OnModuleDestroy
{
  private readonly stub: AgentRuntimeServiceClient | null;

  constructor(
    private readonly client: FleetGrpcClient,
    stub?: AgentRuntimeServiceClient,
  ) {
    this.stub =
      stub ??
      client.createServiceClient(
        (target, creds, opts) =>
          new AgentRuntimeServiceClient(target, creds, opts),
      );
  }

  onModuleDestroy(): void {
    this.stub?.close();
  }

  async getAgentRuntime(
    agentId: string,
    actor: FleetActorContext,
  ): Promise<AgentRuntimeView> {
    const res = await this.client.invokeGateway<
      AgentRuntimeServiceClient,
      GetAgentRuntimeResponse
    >(
      this.stub,
      (stub, md, opts, cb) => stub.getAgentRuntime({ agentId }, md, opts, cb),
      { actor, readOnly: true, retryable: true },
    );
    return {
      agent_id: res.agentId,
      live: res.live,
      ...(res.os ? { os: res.os } : {}),
      ...(res.osVersion ? { os_version: res.osVersion } : {}),
      ...(res.cpuArch ? { cpu_arch: res.cpuArch } : {}),
      ...(res.vendor ? { vendor: res.vendor } : {}),
      ...(res.serialNumber ? { serial_number: res.serialNumber } : {}),
      ...(res.primaryIp ? { primary_ip: res.primaryIp } : {}),
      ...(res.ipAddresses?.length
        ? { ip_addresses: [...res.ipAddresses] }
        : {}),
      ...(res.hostname ? { hostname: res.hostname } : {}),
      ...(res.env ? { env: res.env } : {}),
      ...(res.serviceName ? { service_name: res.serviceName } : {}),
      ...(res.serviceVersion ? { service_version: res.serviceVersion } : {}),
      host_tags: { ...(res.hostTags ?? {}) },
      configured_env_keys: [...(res.configuredEnvKeys ?? [])],
      advertised_capabilities: [...res.advertisedCapabilities],
      available_components: {
        ...(res.availableComponents?.hash
          ? { hash: res.availableComponents.hash }
          : {}),
        complete: res.availableComponents?.complete ?? false,
        items: (res.availableComponents?.items ?? []).map((item) => ({
          kind: item.kind,
          type: item.type,
        })),
        ...(res.availableComponents?.reportedAt
          ? { reported_at: res.availableComponents.reportedAt.toISOString() }
          : {}),
      },
      ...(res.dockerAccess ? { docker_access: res.dockerAccess } : {}),
      ...(res.detectedStacks?.length
        ? {
            detected_stacks: res.detectedStacks.map((s) => ({
              stack: s.stack,
              supported: s.supported,
              source: s.source,
              confidence: s.confidence,
              ...(s.name ? { name: s.name } : {}),
              ...(s.image ? { image: s.image } : {}),
              ...(s.containerName ? { container_name: s.containerName } : {}),
              ...(s.endpointHint ? { endpoint_hint: s.endpointHint } : {}),
              ...(s.ports?.length ? { ports: [...s.ports] } : {}),
            })),
          }
        : {}),
      ...(res.discoveryScannedAt
        ? { discovery_scanned_at: res.discoveryScannedAt.toISOString() }
        : {}),
      ...(res.recommendedTemplates?.length
        ? {
            recommended_templates: res.recommendedTemplates.map((t) => ({
              template_id: t.templateId,
              name: t.name,
              stack: t.stack,
              signal: t.signal,
            })),
          }
        : {}),
      ...(res.lifecycleStatus === 'ACTIVE' || res.lifecycleStatus === 'STALE'
        ? { lifecycle_status: res.lifecycleStatus }
        : {}),
      ...(res.staleSince ? { stale_since: res.staleSince.toISOString() } : {}),
    };
  }

  async checkCompatibility(
    agentId: string,
    requiredComponents: readonly ComponentRefView[],
    actor: FleetActorContext,
    requiredEnvVars?: readonly string[],
  ): Promise<CheckCompatibilityResult> {
    const res = await this.client.invokeGateway<
      AgentRuntimeServiceClient,
      CheckCompatibilityResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.checkCompatibility(
          {
            agentId,
            requiredComponents: requiredComponents.map((ref) => ({
              kind: ref.kind,
              type: ref.type,
            })),
            requiredEnvVars: [...(requiredEnvVars ?? [])],
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: true, retryable: true },
    );
    return {
      compatible: res.compatible,
      reason: res.reason,
      missing: res.missing.map((m) => ({ kind: m.kind, type: m.type })),
      missing_env_vars: [...(res.missingEnvVars ?? [])],
    };
  }
}

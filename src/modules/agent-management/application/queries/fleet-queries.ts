import type {
  AssetId,
  AssetTopologyBatchQueries,
} from '@modules/asset-topology/contracts';
import type {
  FleetActorContext,
  FleetInstallationView,
} from '../ports/fleet/fleet.types';
import type { FleetInstallationPort } from '../ports/fleet/fleet-installation.port';
import type { FleetInvitationPort } from '../ports/fleet/fleet-invitation.port';
import type { AgentBinding } from '../binding/binding.types';
import type {
  BindingQuery,
  InstallationQuery,
  InvitationListQuery,
  FleetBindingReadPort,
  FleetInstallationListPort,
} from './fleet-read.port';
import { FleetNotFoundError } from '../ports/fleet/fleet-errors';

/** Project business binding history without exposing technical generation IDs. */
export function bindingView(binding: AgentBinding) {
  return {
    asset_association_id: binding.bindingId,
    invitation_id: binding.invitationId,
    agent_id: binding.installationId,
    node_id: binding.nodeId,
    association_status: binding.status === 'active' ? 'ACTIVE' : 'REVOKED',
    created_at: binding.createdAt.toISOString(),
    revoked_at: binding.revokedAt?.toISOString() ?? null,
    revocation_operation_id: binding.revocationOperationId ?? null,
  };
}

export class FleetBindingQueries {
  constructor(private readonly bindings: FleetBindingReadPort) {}
  async get(bindingId: string) {
    const item = await this.bindings.get(bindingId);
    if (!item) throw new FleetNotFoundError();
    return bindingView(item);
  }
  async list(query: BindingQuery) {
    const page = await this.bindings.list(query);
    return { items: page.items.map(bindingView), nextCursor: page.nextCursor };
  }
}

/** Compose authoritative technical state with exact Core association and Asset context. */
export class FleetInstallationQueries {
  constructor(
    private readonly installations: FleetInstallationPort,
    private readonly pages: FleetInstallationListPort,
    private readonly bindings: FleetBindingReadPort,
    private readonly assets: AssetTopologyBatchQueries,
  ) {}
  async get(id: string, actor: FleetActorContext) {
    const item = await this.installations.findById({
      installationId: id,
      actor,
    });
    if (!item) throw new FleetNotFoundError();
    return (await this.compose([item]))[0];
  }
  async list(query: InstallationQuery, actor: FleetActorContext) {
    const trimmedSearch = query.search?.trim();
    const searchNodeIds =
      trimmedSearch && this.assets.searchAssetIdsByName
        ? await this.assets.searchAssetIdsByName(trimmedSearch, 100)
        : undefined;
    const page = await this.pages.list(
      {
        ...query,
        ...(trimmedSearch ? { search: trimmedSearch } : {}),
        ...(searchNodeIds && searchNodeIds.length > 0 ? { searchNodeIds } : {}),
      },
      actor,
    );
    return {
      items: await this.compose(page.items),
      nextCursor: page.nextCursor,
    };
  }
  private async compose(items: readonly FleetInstallationView[]) {
    const [bindings, assets] = await Promise.all([
      this.bindings.byGenerations(
        items.flatMap((item) =>
          item.fleetBindingId ? [item.fleetBindingId] : [],
        ),
      ),
      this.assets.getAssets(
        items.flatMap((item) => (item.nodeId ? [item.nodeId as AssetId] : [])),
      ),
    ]);
    const byGeneration = new Map(
      bindings.map((binding) => [binding.fleetBindingId, binding]),
    );
    const byNode = new Map(assets.map((asset) => [asset.id, asset]));
    return items.map((item) => {
      const binding = item.fleetBindingId
        ? byGeneration.get(item.fleetBindingId)
        : undefined;
      const exact =
        binding &&
        binding.installationId === item.installationId &&
        binding.nodeId === item.nodeId
          ? binding
          : null;
      const asset = item.nodeId
        ? byNode.get(item.nodeId as AssetId)
        : undefined;
      return {
        agent_id: item.installationId,
        node: item.nodeId
          ? { id: item.nodeId, name: asset?.name ?? null }
          : null,
        hostname: item.hostname ?? null,
        primary_ip: item.primaryIp ?? null,
        os: item.os ?? null,
        os_version: item.osVersion ?? null,
        env: item.env ?? null,
        collector_version: item.collectorVersion ?? null,
        started_at: item.startedAt ?? null,
        trust_status: item.status,
        connectivity: item.connectivity ?? 'OFFLINE',
        last_seen_at: item.lastSeenAt ?? null,
        config_state: item.configState ?? 'UNASSIGNED',
        managed_by: item.managedBy ?? null,
        policy: item.policy ?? null,
        asset_association: exact
          ? {
              asset_association_id: exact.bindingId,
              association_status:
                exact.status === 'active' ? 'ACTIVE' : 'REVOKED',
            }
          : null,
      };
    });
  }
}

/** Secret-free Fleet enrollment invitation queries enriched with Core Asset names. */
export class FleetInvitationQueries {
  constructor(
    private readonly invitations: FleetInvitationPort,
    private readonly assets: AssetTopologyBatchQueries,
  ) {}

  async list(query: InvitationListQuery, actor: FleetActorContext) {
    const page = await this.invitations.list(query, actor);
    const nodeIds = [
      ...new Set(page.items.map((item) => item.nodeId as AssetId)),
    ];
    const assets =
      nodeIds.length > 0 ? await this.assets.getAssets(nodeIds) : [];
    const byNode = new Map(assets.map((asset) => [asset.id, asset]));
    return {
      items: page.items.map((item) => ({
        invitation_id: item.invitationId,
        status: item.status,
        expires_at: item.expiresAt,
        created_by: item.createdBy,
        node: {
          id: item.nodeId,
          name: byNode.get(item.nodeId as AssetId)?.name ?? null,
        },
        ...(item.createdAt !== undefined ? { created_at: item.createdAt } : {}),
        ...(item.targetAgentId !== undefined
          ? { target_agent_id: item.targetAgentId }
          : {}),
        ...(item.agentId !== undefined ? { agent_id: item.agentId } : {}),
        ...(item.enrollmentId !== undefined
          ? { enrollment_id: item.enrollmentId }
          : {}),
      })),
      nextCursor: page.nextCursor,
    };
  }
}

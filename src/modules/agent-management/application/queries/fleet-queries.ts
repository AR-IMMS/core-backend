import type {
  AssetId,
  AssetTopologyBatchQueries,
} from '@modules/asset-topology/contracts';
import type {
  FleetActorContext,
  FleetInstallationView,
} from '../ports/fleet/fleet.types';
import type { FleetInstallationPort } from '../ports/fleet/fleet-installation.port';
import type { AgentBinding } from '../binding/binding.types';
import type {
  BindingQuery,
  InstallationQuery,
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
    const page = await this.pages.list(query, actor);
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
        trust_status: item.status,
        node: item.nodeId
          ? { id: item.nodeId, name: asset?.name ?? null }
          : null,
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

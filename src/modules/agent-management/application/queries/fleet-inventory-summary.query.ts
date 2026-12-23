import type { FleetInventorySummaryPort } from '../ports/fleet/fleet-inventory-summary.port';
import type { FleetActorContext } from '../ports/fleet/fleet.types';

export interface FleetInventorySummaryView {
  readonly generated_at: string;
  readonly lifecycle: {
    readonly total_agents: number;
    readonly active_nodes: number;
    readonly recently_enrolled_24h: number;
    readonly by_trust_status: {
      readonly ACTIVE: number;
      readonly REVOKED: number;
    };
    readonly pending_invitations: number;
  };
  readonly connectivity: {
    readonly by_status: {
      readonly ONLINE: number;
      readonly OFFLINE: number;
    };
    readonly online_rate: number;
    readonly stale_24h: number;
  };
  readonly configuration: {
    readonly by_state: {
      readonly CONVERGED: number;
      readonly PENDING: number;
      readonly ERROR: number;
      readonly UNASSIGNED: number;
    };
  };
}

export class GetFleetInventorySummaryUseCase {
  constructor(private readonly summaryPort: FleetInventorySummaryPort) {}

  async execute(actor: FleetActorContext): Promise<FleetInventorySummaryView> {
    const snapshot = await this.summaryPort.getSummary(actor);
    const activeTotal = snapshot.lifecycle.byTrustStatus.active;
    const onlineRate =
      activeTotal > 0
        ? Number(
            (snapshot.connectivity.byStatus.online / activeTotal).toFixed(4),
          )
        : 0;

    return {
      generated_at: snapshot.generatedAt.toISOString(),
      lifecycle: {
        total_agents: snapshot.lifecycle.totalAgents,
        active_nodes: snapshot.lifecycle.activeNodes,
        recently_enrolled_24h: snapshot.lifecycle.recentlyEnrolled24h,
        by_trust_status: {
          ACTIVE: snapshot.lifecycle.byTrustStatus.active,
          REVOKED: snapshot.lifecycle.byTrustStatus.revoked,
        },
        pending_invitations: snapshot.lifecycle.pendingInvitations,
      },
      connectivity: {
        by_status: {
          ONLINE: snapshot.connectivity.byStatus.online,
          OFFLINE: snapshot.connectivity.byStatus.offline,
        },
        online_rate: onlineRate,
        stale_24h: snapshot.connectivity.stale24h,
      },
      configuration: {
        by_state: {
          CONVERGED: snapshot.configuration.byState.converged,
          PENDING: snapshot.configuration.byState.pending,
          ERROR: snapshot.configuration.byState.error,
          UNASSIGNED: snapshot.configuration.byState.unassigned,
        },
      },
    };
  }
}

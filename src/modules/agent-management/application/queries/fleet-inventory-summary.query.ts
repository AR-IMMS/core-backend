import type { FleetInventorySummaryPort } from '../ports/fleet/fleet-inventory-summary.port';
import type { FleetActorContext } from '../ports/fleet/fleet.types';

export interface FleetInventorySummaryView {
  readonly generated_at: string;
  readonly total_agents: number;
  readonly active_nodes: number;
  readonly online_active_agents: number;
  readonly offline_active_agents: number;
  readonly unknown_connectivity_active_agents: number;
  readonly active_online_rate: number;
  readonly stale_agents_24h: number;
  readonly recently_enrolled_24h: number;
  readonly by_status: {
    readonly ACTIVE: number;
    readonly REVOKED: number;
    readonly UNKNOWN: number;
  };
  readonly by_config_state: {
    readonly EFFECTIVE: number;
    readonly IN_PROGRESS: number;
    readonly FAILED: number;
    readonly DRIFT_OR_CONFLICT: number;
    readonly UNASSIGNED: number;
  };
}

export class GetFleetInventorySummaryUseCase {
  constructor(private readonly summaryPort: FleetInventorySummaryPort) {}

  async execute(actor: FleetActorContext): Promise<FleetInventorySummaryView> {
    const snapshot = await this.summaryPort.getSummary(actor);
    const activeTotal = snapshot.byStatus.active;
    const activeOnlineRate =
      activeTotal > 0
        ? Number((snapshot.onlineActiveAgents / activeTotal).toFixed(4))
        : 0;

    return {
      generated_at: snapshot.generatedAt.toISOString(),
      total_agents: snapshot.totalAgents,
      active_nodes: snapshot.activeNodes,
      online_active_agents: snapshot.onlineActiveAgents,
      offline_active_agents: snapshot.offlineActiveAgents,
      unknown_connectivity_active_agents:
        snapshot.unknownConnectivityActiveAgents,
      active_online_rate: activeOnlineRate,
      stale_agents_24h: snapshot.staleAgents24h,
      recently_enrolled_24h: snapshot.recentlyEnrolled24h,
      by_status: {
        ACTIVE: snapshot.byStatus.active,
        REVOKED: snapshot.byStatus.revoked,
        UNKNOWN: snapshot.byStatus.unknown,
      },
      by_config_state: {
        EFFECTIVE: snapshot.byConfigState.effective,
        IN_PROGRESS: snapshot.byConfigState.inProgress,
        FAILED: snapshot.byConfigState.failed,
        DRIFT_OR_CONFLICT: snapshot.byConfigState.driftOrConflict,
        UNASSIGNED: snapshot.byConfigState.unassigned,
      },
    };
  }
}

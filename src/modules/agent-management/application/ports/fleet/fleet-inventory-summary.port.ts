import type { FleetActorContext } from './fleet.types';

export interface FleetTrustStatusCounts {
  readonly active: number;
  readonly revoked: number;
}

export interface FleetConnectivityStatusCounts {
  readonly online: number;
  readonly offline: number;
}

export interface FleetConfigStateCounts {
  readonly converged: number;
  readonly pending: number;
  readonly error: number;
  readonly unassigned: number;
}

export interface FleetInventorySummarySnapshot {
  readonly generatedAt: Date;
  readonly lifecycle: {
    readonly totalAgents: number;
    readonly activeNodes: number;
    readonly recentlyEnrolled24h: number;
    readonly byTrustStatus: FleetTrustStatusCounts;
    readonly pendingInvitations: number;
  };
  readonly connectivity: {
    readonly byStatus: FleetConnectivityStatusCounts;
    readonly onlineRate: number;
    readonly stale24h: number;
  };
  readonly configuration: {
    readonly byState: FleetConfigStateCounts;
  };
}

export interface FleetInventorySummaryPort {
  getSummary(actor: FleetActorContext): Promise<FleetInventorySummarySnapshot>;
}

export const FLEET_INVENTORY_SUMMARY_PORT = Symbol(
  'FLEET_INVENTORY_SUMMARY_PORT',
);

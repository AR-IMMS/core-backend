import type { FleetActorContext } from './fleet.types';

export interface FleetTrustStatusCounts {
  readonly active: number;
  readonly revoked: number;
  readonly unknown: number;
}

export interface FleetConfigStateCounts {
  readonly effective: number;
  readonly inProgress: number;
  readonly failed: number;
  readonly driftOrConflict: number;
  readonly unassigned: number;
}

export interface FleetInventorySummarySnapshot {
  readonly generatedAt: Date;
  readonly totalAgents: number;
  readonly activeNodes: number;
  readonly onlineActiveAgents: number;
  readonly offlineActiveAgents: number;
  readonly unknownConnectivityActiveAgents: number;
  readonly staleAgents24h: number;
  readonly recentlyEnrolled24h: number;
  readonly byStatus: FleetTrustStatusCounts;
  readonly byConfigState: FleetConfigStateCounts;
}

export interface FleetInventorySummaryPort {
  getSummary(actor: FleetActorContext): Promise<FleetInventorySummarySnapshot>;
}

export const FLEET_INVENTORY_SUMMARY_PORT = Symbol(
  'FLEET_INVENTORY_SUMMARY_PORT',
);

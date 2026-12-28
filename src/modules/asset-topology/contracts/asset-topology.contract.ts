import type {
  AssetDiscoverySnapshot,
  AssetHardwareInfo,
  AssetLifecycleState,
} from '../domain/asset/asset';

/** Opaque canonical Asset identity exposed to module consumers. */
export type AssetId = string & { readonly __assetTopologyId: 'AssetId' };

/** Opaque canonical Rack identity exposed to module consumers. */
export type RackId = string & { readonly __assetTopologyId: 'RackId' };

/** Opaque canonical Room identity exposed to module consumers. */
export type RoomId = string & { readonly __assetTopologyId: 'RoomId' };

/** Opaque identity of the seeded Asset Type referenced by an Asset. */
export type AssetTypeId = string & {
  readonly __assetTopologyId: 'AssetTypeId';
};

/** Lifecycle states relevant to Asset consumers. */
export type {
  AssetDetectedStack,
  AssetDiscoverySnapshot,
  AssetHardwareInfo,
  AssetLifecycleState,
  AssetRecommendedTemplate,
} from '../domain/asset/asset';

/** Asset lifecycle states Maintenance may request through its public contract. */
export type AssetTopologyMaintenanceState = 'ACTIVE' | 'MAINTENANCE';

/** Current Rack/U assignment, or `null` when the Asset is unassigned. */
export interface AssetCurrentPlacement {
  readonly rackId: RackId;
  readonly uPosition: number;
}

/** Time-bounded historical Asset Location interval. */
export interface AssetPlacementHistoryEntry extends AssetCurrentPlacement {
  readonly validFrom: string;
  readonly validTo: string | null;
}

/** Minimal canonical Asset reference for registry and placement consumers. */
export interface AssetReference {
  readonly id: AssetId;
  readonly name: string;
  readonly assetTypeId: AssetTypeId;
  readonly lifecycleState: AssetLifecycleState;
  readonly currentPlacement: AssetCurrentPlacement | null;
  readonly agentId?: string | null;
  readonly hardware?: AssetHardwareInfo | null;
  readonly discovery?: AssetDiscoverySnapshot | null;
}

export interface AssetTopologyBatchQueries {
  getAssets(ids: readonly AssetId[]): Promise<readonly AssetReference[]>;
  searchAssetIdsByName?(
    search: string,
    limit?: number,
  ): Promise<readonly string[]>;
}

/** Independently provided Asset lookup for consumers that do not need topology. */
export interface AssetTopologyAssetQueries {
  getAsset(assetId: AssetId): Promise<AssetReference | null>;
  getAgentEnrollmentNodeEligibility(assetId: AssetId): Promise<{
    readonly exists: boolean;
    readonly active: boolean;
    readonly hasActivePlacement: boolean;
    readonly lifecycleState?: AssetLifecycleState | null;
  }>;
  getAssetPlacementHistory(
    assetId: AssetId,
  ): Promise<readonly AssetPlacementHistoryEntry[]>;
}

/** Current Room-map location of a Rack, or `null` when it has no location. */
export interface RackCurrentLocation {
  readonly roomId: RoomId;
  readonly column: number;
  readonly row: number;
  readonly rotation: 0 | 90 | 180 | 270;
}

/** Historical Room-map location interval for a Rack. */
export interface RackLocationHistoryEntry extends RackCurrentLocation {
  readonly validFrom: string;
  readonly validTo: string | null;
}

/** Minimal canonical Rack reference for topology and placement consumers. */
export interface RackReference {
  readonly id: RackId;
  readonly name: string;
  readonly uCapacity: number;
  readonly status: 'ACTIVE' | 'RETIRED';
  readonly currentLocation: RackCurrentLocation | null;
}

/** Physical map facts needed to render a Room and its Rack placements. */
export interface RoomMapReference {
  readonly id: RoomId;
  readonly status: 'ACTIVE' | 'RETIRED';
  readonly widthMm: number;
  readonly depthMm: number;
  readonly gridSnapMm: number;
  readonly columns: number;
  readonly rows: number;
  readonly layoutRevision: number;
  readonly walkwayCells: readonly {
    readonly column: number;
    readonly row: number;
  }[];
  readonly capacity: {
    readonly totalCells: number;
    readonly rackCapacityCells: number;
    readonly activeRackCount: number;
    readonly freeRackCells: number;
  };
  readonly racks: readonly RackReference[];
}

/** Rack and Room-map queries exposed separately from the Asset query. */
export interface AssetTopologyRackQueries {
  getRack(rackId: RackId): Promise<RackReference | null>;
  getRoomMap(roomId: RoomId): Promise<RoomMapReference | null>;
  getRackLocationHistory(
    rackId: RackId,
  ): Promise<readonly RackLocationHistoryEntry[]>;
}

/** Read-only Asset & Topology queries exposed across module boundaries. */
export interface AssetTopologyQueries
  extends AssetTopologyAssetQueries, AssetTopologyRackQueries {}

/** A request for the Asset-owned maintenance lifecycle transition. */
export interface RequestAssetMaintenanceStateChange {
  readonly assetId: AssetId;
  readonly targetState: AssetTopologyMaintenanceState;
  readonly reason?: string;
  readonly source:
    | { readonly type: 'maintenance_activity'; readonly id: string }
    | { readonly type: 'manual'; readonly ticketId?: string };
}

/** Actor attribution passed by the authorized calling use case. */
export interface AssetTopologyCommandActor {
  readonly type: string;
  readonly id: string;
  readonly context?: {
    readonly request_id?: string;
    readonly trace_id?: string;
  };
}

/**
 * Validated command boundary used by Maintenance.
 * The implementation validates Asset-owned lifecycle rules. Callers must
 * authorize manual requests and confirm Maintenance Activity coordination
 * before requesting `ACTIVE`; those records remain owned by their modules.
 */
export interface AssetTopologyMaintenanceCommands {
  requestMaintenanceStateChange(
    request: RequestAssetMaintenanceStateChange,
    actor: AssetTopologyCommandActor,
  ): Promise<void>;
}

/**
 * Internal module-to-module application contract for Asset & Topology.
 * Keep its provider unbound until Asset and Rack query implementations are
 * complete; Dashboard REST/OpenAPI DTOs do not belong in this contract.
 */
export interface AssetTopologyConsumerContract
  extends AssetTopologyQueries, AssetTopologyMaintenanceCommands {}

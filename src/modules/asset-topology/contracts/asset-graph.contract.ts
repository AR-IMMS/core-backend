export const ASSET_GRAPH_QUERIES_PORT = Symbol('ASSET_GRAPH_QUERIES_PORT');

export type GraphNodeKind = 'site' | 'room' | 'rack' | 'asset' | 'workload';

export type GraphEdgeKind =
  'contains' | 'runs_on' | 'depends_on' | 'powered_by' | 'cooled_by';

export type ExplicitGraphEdgeKind = 'depends_on' | 'powered_by' | 'cooled_by';

export type LinkStatus = 'LINKED' | 'UNRESOLVED';

export type AssetRef = `${GraphNodeKind}:${string}`;

export interface AssetGraphNode {
  readonly ref: AssetRef;
  readonly kind: GraphNodeKind;
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly asset_type: string | null;
  readonly labels: Readonly<Record<string, string>>;
}

export interface AssetGraphEdge {
  readonly id: string;
  readonly kind: GraphEdgeKind;
  readonly src_ref: AssetRef;
  readonly dst_ref: AssetRef;
  readonly weight: number;
  readonly source: 'derived' | 'explicit';
}

export interface AssetGraphSnapshot {
  readonly graph_version: string;
  readonly generated_at: string;
  readonly node_count: number;
  readonly edge_count: number;
  readonly nodes: readonly AssetGraphNode[];
  readonly edges: readonly AssetGraphEdge[];
}

export interface BlastRadiusImpact {
  readonly asset_ref: AssetRef;
  readonly kind: GraphNodeKind;
  readonly name: string;
  readonly distance: number;
  readonly path_edge_kinds: readonly GraphEdgeKind[];
}

export interface BlastRadiusResult {
  readonly root_asset_ref: AssetRef;
  readonly graph_version: string;
  readonly max_depth: number;
  readonly impacted: readonly BlastRadiusImpact[];
}

export interface TelemetryTargetHint {
  readonly service_name?: string;
  readonly host_name?: string;
  readonly container_name?: string;
  readonly node_id?: string;
  readonly asset_ref?: string;
  readonly asset_id?: string;
}

export interface LocationScope {
  readonly site_id: string | null;
  readonly room_id: string | null;
  readonly rack_id?: string | null;
  readonly asset_id?: string | null;
}

export type TargetOperationalState = 'ACTIVE' | 'MAINTENANCE';

export type TelemetryTargetResolution =
  | {
      readonly link_status: 'LINKED';
      readonly asset_ref: AssetRef;
      readonly graph_version: string;
      readonly match_reason:
        | 'explicit_asset_ref'
        | 'explicit_asset_id'
        | 'workload_service'
        | 'node_id'
        | 'asset_hostname_or_label'
        | 'container_to_workload';
      readonly target_lifecycle_state?: TargetOperationalState;
      readonly correlation_scope_key?: string;
      readonly location_scope?: LocationScope;
    }
  | {
      readonly link_status: 'UNRESOLVED';
      readonly asset_ref: null;
      readonly graph_version: string;
      readonly match_reason: null;
    };

export interface AssetGraphQueriesPort {
  getSnapshot(scope?: {
    readonly site_id?: string;
  }): Promise<AssetGraphSnapshot>;
  computeBlastRadius(
    rootRef: AssetRef,
    maxDepth?: number,
  ): Promise<BlastRadiusResult | null>;
  resolveAndComputeBlastRadius(
    rawRef: string,
    maxDepth?: number,
  ): Promise<BlastRadiusResult | null>;
  resolveTelemetryTarget(
    hint: TelemetryTargetHint,
  ): Promise<TelemetryTargetResolution>;
  computeUndirectedDistance(
    refA: AssetRef,
    refB: AssetRef,
    maxHops?: number,
  ): Promise<number | null>;
  computeCausalDistance(
    refA: AssetRef,
    refB: AssetRef,
    maxHops?: number,
    snapshot?: AssetGraphSnapshot,
  ): Promise<number | null>;
  resolveLocationScope(ref: AssetRef): Promise<LocationScope>;
}

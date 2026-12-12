import type { UnitOfWorkContext } from '@platform/events';
import type {
  AssetRef,
  ExplicitGraphEdgeKind,
} from '../../contracts/asset-graph.contract';

export interface GraphSiteRecord {
  readonly id: string;
  readonly name: string;
}

export interface GraphRoomRecord {
  readonly id: string;
  readonly name: string;
  readonly siteId: string;
  readonly status: string;
}

export interface GraphRackRecord {
  readonly id: string;
  readonly name: string;
  readonly uCapacity: number;
  readonly status: string;
  readonly roomId: string | null;
}

export interface GraphAssetRecord {
  readonly id: string;
  readonly name: string;
  readonly assetTypeId: string;
  readonly lifecycleState: string;
  readonly agentId: string | null;
  readonly rackId: string | null;
  readonly uPosition: number | null;
  readonly labels?: Readonly<Record<string, string>>;
}

export interface GraphWorkloadRecord {
  readonly id: string;
  readonly name: string;
  readonly serviceName: string;
  readonly containerName: string | null;
  readonly hostAssetId: string;
  readonly status: 'ACTIVE' | 'DEGRADED' | 'INACTIVE' | 'UNKNOWN';
  readonly labels?: Readonly<Record<string, string>>;
}

export interface StoredGraphRelation {
  readonly id: string;
  readonly srcRef: AssetRef;
  readonly dstRef: AssetRef;
  readonly kind: ExplicitGraphEdgeKind;
  readonly weight: number;
  readonly idempotencyKey?: string;
  readonly createdAt: Date;
  readonly auditSequence: number;
}

export interface AssetGraphReadDataset {
  readonly sites: readonly GraphSiteRecord[];
  readonly rooms: readonly GraphRoomRecord[];
  readonly racks: readonly GraphRackRecord[];
  readonly assets: readonly GraphAssetRecord[];
  readonly workloads: readonly GraphWorkloadRecord[];
  readonly relations: readonly StoredGraphRelation[];
}

export interface CreateGraphRelationInput {
  readonly id: string;
  readonly srcRef: AssetRef;
  readonly dstRef: AssetRef;
  readonly kind: ExplicitGraphEdgeKind;
  readonly weight: number;
  readonly idempotencyKey?: string;
  readonly createdAt: Date;
}

export interface AssetGraphStorePort {
  loadDataset(context?: UnitOfWorkContext): Promise<AssetGraphReadDataset>;
  findRelationById(
    id: string,
    context?: UnitOfWorkContext,
  ): Promise<StoredGraphRelation | null>;
  findRelationByIdempotencyKey(
    idempotencyKey: string,
    context?: UnitOfWorkContext,
  ): Promise<StoredGraphRelation | null>;
  createRelation(
    input: CreateGraphRelationInput,
    context: UnitOfWorkContext,
  ): Promise<StoredGraphRelation>;
  deleteRelationById(
    id: string,
    context: UnitOfWorkContext,
  ): Promise<StoredGraphRelation | null>;
}

import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession } from 'mongoose';
import type { UnitOfWorkContext } from '@platform/events';
import type {
  AssetGraphReadDataset,
  AssetGraphStorePort,
  CreateGraphRelationInput,
  StoredGraphRelation,
} from '../../application/graph/asset-graph-store.port';
import { AssetGraphRelationConflictError } from '../../application/graph/asset-graph.errors';
import { ASSET_MODEL, type AssetEntry } from './asset.schema';
import {
  ASSET_TOPOLOGY_ASSET_LOCATION_MODEL,
  type AssetLocationEntry,
} from './asset-placement.schema';
import {
  TOPOLOGY_RACK_LOCATION_MODEL,
  TOPOLOGY_RACK_MODEL,
  TOPOLOGY_ROOM_MODEL,
  TOPOLOGY_SITE_MODEL,
  type TopologyRackEntry,
  type TopologyRackLocationEntry,
  type TopologyRoomEntry,
  type TopologySiteEntry,
} from './topology.schema';
import {
  ASSET_TOPOLOGY_GRAPH_RELATION_MODEL,
  ASSET_TOPOLOGY_WORKLOAD_MODEL,
  type AssetGraphRelationEntry,
  type AssetWorkloadEntry,
} from './asset-graph.schema';
import type { AssetRef } from '../../contracts/asset-graph.contract';

interface LeanExec<TResult> {
  exec(): Promise<TResult>;
}

interface MongoReadQuery<TResult> {
  session(session: ClientSession): MongoReadQuery<TResult>;
  sort(fields: Record<string, 1 | -1>): MongoReadQuery<TResult>;
  lean(): LeanExec<TResult>;
  exec(): Promise<TResult>;
}

interface ReadOnlyModel<TDoc> {
  find(filter: Record<string, unknown>): MongoReadQuery<TDoc[]>;
}

type WorkloadModel = ReadOnlyModel<AssetWorkloadEntry>;

interface GraphRelationModel extends ReadOnlyModel<AssetGraphRelationEntry> {
  findOne(
    filter: Record<string, unknown>,
  ): MongoReadQuery<AssetGraphRelationEntry | null>;
  create(
    docs: readonly Omit<AssetGraphRelationEntry, 'auditSequence'>[],
    options?: { readonly session?: ClientSession },
  ): Promise<AssetGraphRelationEntry[]>;
  findOneAndDelete(
    filter: Record<string, unknown>,
    options?: { readonly session?: ClientSession },
  ): MongoReadQuery<AssetGraphRelationEntry | null>;
}

type AssetEntryWithOptionalLabels = AssetEntry & {
  readonly labels?: Record<string, string>;
};

@Injectable()
export class MongoAssetGraphStore implements AssetGraphStorePort {
  constructor(
    @InjectModel(TOPOLOGY_SITE_MODEL)
    private readonly sites: ReadOnlyModel<TopologySiteEntry>,
    @InjectModel(TOPOLOGY_ROOM_MODEL)
    private readonly rooms: ReadOnlyModel<TopologyRoomEntry>,
    @InjectModel(TOPOLOGY_RACK_MODEL)
    private readonly racks: ReadOnlyModel<TopologyRackEntry>,
    @InjectModel(TOPOLOGY_RACK_LOCATION_MODEL)
    private readonly rackLocations: ReadOnlyModel<TopologyRackLocationEntry>,
    @InjectModel(ASSET_MODEL)
    private readonly assets: ReadOnlyModel<AssetEntryWithOptionalLabels>,
    @InjectModel(ASSET_TOPOLOGY_ASSET_LOCATION_MODEL)
    private readonly assetLocations: ReadOnlyModel<AssetLocationEntry>,
    @InjectModel(ASSET_TOPOLOGY_WORKLOAD_MODEL)
    private readonly workloads: WorkloadModel,
    @InjectModel(ASSET_TOPOLOGY_GRAPH_RELATION_MODEL)
    private readonly relations: GraphRelationModel,
  ) {}

  async loadDataset(
    context?: UnitOfWorkContext,
  ): Promise<AssetGraphReadDataset> {
    const activeWindowFilter = {
      $or: [{ validTo: null }, { validTo: { $exists: false } }],
    };

    const [
      sites,
      rooms,
      racks,
      rackLocations,
      assets,
      assetLocations,
      workloads,
      relations,
    ] = await Promise.all([
      this.execFind(this.sites, {}, context),
      this.execFind(this.rooms, { status: { $ne: 'RETIRED' } }, context),
      this.execFind(this.racks, { status: { $ne: 'RETIRED' } }, context),
      this.execFind(this.rackLocations, activeWindowFilter, context),
      this.execFind(
        this.assets,
        { lifecycleState: { $ne: 'RETIRED' } },
        context,
      ),
      this.execFind(this.assetLocations, activeWindowFilter, context),
      this.execFind(this.workloads, { status: { $ne: 'INACTIVE' } }, context),
      this.execFind(this.relations, {}, context),
    ]);

    const roomByRackId = new Map<string, string>();
    for (const loc of rackLocations) {
      roomByRackId.set(loc.rackId, loc.roomId);
    }

    const placementByAssetId = new Map<
      string,
      { readonly rackId: string; readonly uPosition: number }
    >();
    for (const loc of assetLocations) {
      placementByAssetId.set(loc.assetId, {
        rackId: loc.rackId,
        uPosition: loc.uPosition,
      });
    }

    return {
      sites: sites.map((site) => ({
        id: site.id,
        name: site.name,
      })),
      rooms: rooms.map((room) => ({
        id: room.id,
        name: room.name,
        siteId: room.siteId,
        status: room.status ?? 'ACTIVE',
      })),
      racks: racks.map((rack) => ({
        id: rack.id,
        name: rack.name,
        uCapacity: rack.uCapacity,
        status: rack.status ?? 'ACTIVE',
        roomId: roomByRackId.get(rack.id) ?? null,
      })),
      assets: assets.map((asset) => {
        const placement = placementByAssetId.get(asset.id);
        return {
          id: asset.id,
          name: asset.name,
          assetTypeId: asset.assetTypeId,
          lifecycleState: asset.lifecycleState,
          agentId: asset.agentId ?? null,
          rackId: placement?.rackId ?? null,
          uPosition: placement?.uPosition ?? null,
          labels: asset.labels,
        };
      }),
      workloads: workloads.map((w) => ({
        id: w.id,
        name: w.name,
        serviceName: w.serviceName,
        containerName: w.containerName ?? null,
        hostAssetId: w.hostAssetId,
        status: w.status,
        labels: w.labels,
      })),
      relations: relations.map(toStoredRelation),
    };
  }

  async findRelationById(
    id: string,
    context?: UnitOfWorkContext,
  ): Promise<StoredGraphRelation | null> {
    let query = this.relations.findOne({ id });
    if (context) {
      query = query.session(context as unknown as ClientSession);
    }
    const found = await query.lean().exec();
    return found ? toStoredRelation(found) : null;
  }

  async findRelationByIdempotencyKey(
    idempotencyKey: string,
    context?: UnitOfWorkContext,
  ): Promise<StoredGraphRelation | null> {
    let query = this.relations.findOne({ idempotencyKey });
    if (context) {
      query = query.session(context as unknown as ClientSession);
    }
    const found = await query.lean().exec();
    return found ? toStoredRelation(found) : null;
  }

  async createRelation(
    input: CreateGraphRelationInput,
    context: UnitOfWorkContext,
  ): Promise<StoredGraphRelation> {
    const session = context as unknown as ClientSession;
    try {
      const [created] = await this.relations.create(
        [
          {
            id: input.id,
            srcRef: input.srcRef,
            dstRef: input.dstRef,
            kind: input.kind,
            weight: input.weight,
            ...(input.idempotencyKey
              ? { idempotencyKey: input.idempotencyKey }
              : {}),
            createdAt: input.createdAt,
          },
        ],
        { session },
      );
      return toStoredRelation(created);
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AssetGraphRelationConflictError(
          input.srcRef,
          input.dstRef,
          input.kind,
        );
      }
      throw error;
    }
  }

  async deleteRelationById(
    id: string,
    context: UnitOfWorkContext,
  ): Promise<StoredGraphRelation | null> {
    const session = context as unknown as ClientSession;
    const deleted = await this.relations
      .findOneAndDelete({ id }, { session })
      .lean()
      .exec();
    return deleted ? toStoredRelation(deleted) : null;
  }

  private async execFind<TDoc>(
    model: ReadOnlyModel<TDoc>,
    filter: Record<string, unknown>,
    context?: UnitOfWorkContext,
  ): Promise<TDoc[]> {
    let query = model.find(filter).sort({ id: 1 });
    if (context) {
      query = query.session(context as unknown as ClientSession);
    }
    return query.lean().exec();
  }
}

function toStoredRelation(doc: AssetGraphRelationEntry): StoredGraphRelation {
  return {
    id: doc.id,
    srcRef: doc.srcRef as AssetRef,
    dstRef: doc.dstRef as AssetRef,
    kind: doc.kind,
    weight: doc.weight,
    ...(doc.idempotencyKey ? { idempotencyKey: doc.idempotencyKey } : {}),
    createdAt:
      doc.createdAt instanceof Date ? doc.createdAt : new Date(doc.createdAt),
    auditSequence: doc.auditSequence ?? 1,
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { readonly code?: unknown }).code === 11000
  );
}

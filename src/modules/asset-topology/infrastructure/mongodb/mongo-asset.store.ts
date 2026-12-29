import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession } from 'mongoose';
import type { UnitOfWorkContext } from '@platform/events';
import type { AssetCatalogStorePort } from '../../application/assets/asset-catalog.port';
import type { AssetModelCatalogEntry } from '../../application/assets/asset-catalog.port';
import type { AssetPurgeStorePort } from '../../application/assets/asset-store.port';
import type { AssetAgentProjectionCommands } from '../../contracts/asset-agent-projection.contract';
import {
  Asset,
  type AssetDiscoverySnapshot,
  type AssetHardwareInfo,
} from '../../domain/asset/asset';
import type {
  AssetModelReference,
  AssetTypeReference,
} from '../../domain/asset/asset';
import {
  ASSET_MODEL,
  ASSET_MODEL_MODEL,
  ASSET_TYPE_MODEL,
} from './asset.schema';
import { ASSET_TOPOLOGY_ASSET_LOCATION_COLLECTION } from './asset-placement.schema';

interface LeanQuery<T> {
  exec(): Promise<T>;
}
interface MongoQuery<T> {
  session(session: ClientSession): MongoQuery<T>;
  select(fields: string): MongoQuery<T>;
  sort(fields: Record<string, 1 | -1>): MongoQuery<T>;
  limit(count: number): MongoQuery<T>;
  lean(): LeanQuery<T>;
  exec(): Promise<T>;
}
interface MongoAggregate<T> {
  exec(): Promise<T>;
}
interface AssetDocument {
  id: string;
  name: string;
  assetTypeId: string;
  assetModelId?: string;
  serialNumber?: string;
  lifecycleState: 'ACTIVE' | 'MAINTENANCE' | 'RETIRED';
  auditSequence: number;
  agentId?: string;
  agentBindingGeneration?: string;
  agentBindingRevision?: number;
  hardware?: AssetHardwareInfo | null;
  discovery?: AssetDiscoverySnapshot | null;
}
interface CatalogDocument {
  id: string;
  assetTypeId?: string;
  name?: string;
}
interface Model<T> {
  aggregate<R>(
    pipeline: readonly Record<string, unknown>[],
  ): MongoAggregate<R[]>;
  findOne(filter: Record<string, unknown>): MongoQuery<T | null>;
  find(filter: Record<string, unknown>): MongoQuery<T[]>;
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: Record<string, unknown>,
  ): MongoQuery<T | null>;
  findOneAndDelete(filter: Record<string, unknown>): MongoQuery<T | null>;
}

/** Mongo persistence for Assets and their read-only Type/Model catalog. */
@Injectable()
export class MongoAssetStore
  implements
    AssetPurgeStorePort,
    AssetCatalogStorePort,
    AssetAgentProjectionCommands
{
  constructor(
    @InjectModel(ASSET_MODEL) private readonly assets: Model<AssetDocument>,
    @InjectModel(ASSET_TYPE_MODEL)
    private readonly types: Model<CatalogDocument>,
    @InjectModel(ASSET_MODEL_MODEL)
    private readonly models: Model<CatalogDocument>,
  ) {}

  async findType(
    typeId: string,
    context?: UnitOfWorkContext,
  ): Promise<AssetTypeReference | null> {
    let query = this.types.findOne({ id: typeId }).select('id');
    if (context) query = query.session(context as unknown as ClientSession);
    const found = await query.lean().exec();
    return found ? { id: found.id } : null;
  }

  async findModel(
    modelId: string,
    context?: UnitOfWorkContext,
  ): Promise<AssetModelReference | null> {
    let query = this.models.findOne({ id: modelId }).select('id assetTypeId');
    if (context) query = query.session(context as unknown as ClientSession);
    const found = await query.lean().exec();
    return found?.assetTypeId
      ? { id: found.id, assetTypeId: found.assetTypeId }
      : null;
  }

  async listModels(
    assetTypeId?: string,
  ): Promise<readonly AssetModelCatalogEntry[]> {
    const filter = assetTypeId ? { assetTypeId } : {};
    const documents = await this.models
      .find(filter)
      .select('id assetTypeId name')
      .sort({ id: 1 })
      .lean()
      .exec();
    return documents
      .filter(
        (
          document,
        ): document is CatalogDocument & {
          assetTypeId: string;
          name: string;
        } => Boolean(document.assetTypeId && document.name),
      )
      .map(({ id, assetTypeId, name }) => ({ id, assetTypeId, name }));
  }

  async findById(
    assetId: string,
    context?: UnitOfWorkContext,
  ): Promise<Asset | null> {
    let query = this.assets.findOne({ id: assetId });
    if (context) query = query.session(context as unknown as ClientSession);
    const found = await query.lean().exec();
    return found ? toAsset(found) : null;
  }

  async save(asset: Asset, context: UnitOfWorkContext): Promise<number> {
    const result = await this.assets
      .findOneAndUpdate(
        { id: asset.id },
        {
          $set: {
            name: asset.name,
            lifecycleState: asset.lifecycleState,
            ...(asset.assetModelId === undefined
              ? {}
              : { assetModelId: asset.assetModelId }),
            ...(asset.serialNumber === undefined
              ? {}
              : { serialNumber: asset.serialNumber }),
          },
          $unset: {
            ...(asset.assetModelId === undefined ? { assetModelId: 1 } : {}),
            ...(asset.serialNumber === undefined ? { serialNumber: 1 } : {}),
          },
          $setOnInsert: {
            id: asset.id,
            assetTypeId: asset.assetTypeId,
            agentBindingRevision: 0,
          },
          $inc: { auditSequence: 1 },
        },
        {
          upsert: true,
          returnDocument: 'after',
          setDefaultsOnInsert: false,
          session: context,
        },
      )
      .lean()
      .exec();
    if (!result)
      throw new Error('Asset save did not return its Audit sequence');
    return result.auditSequence;
  }

  async setActiveAgent(
    input: {
      readonly assetId: string;
      readonly agentId: string;
      readonly bindingGeneration: string;
    },
    context: UnitOfWorkContext,
  ): Promise<void> {
    await this.assets
      .findOneAndUpdate(
        { id: input.assetId },
        {
          $set: {
            agentId: input.agentId,
            agentBindingGeneration: input.bindingGeneration,
          },
          $inc: { agentBindingRevision: 1 },
        },
        { session: context },
      )
      .lean()
      .exec();
  }

  async clearActiveAgent(
    input: {
      readonly assetId: string;
      readonly agentId: string;
      readonly bindingGeneration: string;
    },
    context: UnitOfWorkContext,
  ): Promise<void> {
    // Compare-generation guard prevents a delayed unlink from clearing a newer binding.
    await this.assets
      .findOneAndUpdate(
        {
          id: input.assetId,
          agentId: input.agentId,
          agentBindingGeneration: input.bindingGeneration,
        },
        {
          $unset: { agentId: 1, agentBindingGeneration: 1 },
          $set: { discovery: null },
          $inc: { agentBindingRevision: 1 },
        },
        { session: context },
      )
      .lean()
      .exec();
  }

  async updateHardwareByAgentId(input: {
    readonly agentId: string;
    readonly hardware: AssetHardwareInfo;
  }): Promise<boolean> {
    const updated = await this.assets
      .findOneAndUpdate(
        { agentId: input.agentId },
        {
          $set: {
            hardware: {
              serialNumber: input.hardware.serialNumber,
              cpuArch: input.hardware.cpuArch,
              primaryIp: input.hardware.primaryIp,
              ipAddresses: [...input.hardware.ipAddresses],
              os: input.hardware.os,
              osVersion: input.hardware.osVersion,
              vendor: input.hardware.vendor,
              hostname: input.hardware.hostname,
              observedAt: input.hardware.observedAt,
            },
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    return Boolean(updated);
  }

  async updateDiscoveryByAgentId(input: {
    readonly agentId: string;
    readonly discovery: AssetDiscoverySnapshot;
  }): Promise<boolean> {
    const updated = await this.assets
      .findOneAndUpdate(
        { agentId: input.agentId },
        {
          $set: {
            discovery: {
              dockerAccess: input.discovery.dockerAccess,
              detectedStacks: input.discovery.detectedStacks.map((s) => ({
                stack: s.stack,
                supported: s.supported,
                source: s.source,
                confidence: s.confidence,
                ...(s.name ? { name: s.name } : {}),
                ...(s.image ? { image: s.image } : {}),
                ...(s.containerName ? { containerName: s.containerName } : {}),
                ...(s.endpointHint ? { endpointHint: s.endpointHint } : {}),
                ...(s.ports ? { ports: [...s.ports] } : {}),
              })),
              recommendedTemplates: input.discovery.recommendedTemplates.map(
                (t) => ({
                  templateId: t.templateId,
                  name: t.name,
                  stack: t.stack,
                  signal: t.signal,
                }),
              ),
              scannedAt: input.discovery.scannedAt,
            },
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    return Boolean(updated);
  }

  async purge(
    assetId: string,
    context: UnitOfWorkContext,
  ): Promise<number | null> {
    const deleted = await this.assets
      .findOneAndDelete({ id: assetId })
      .session(context as unknown as ClientSession)
      .lean()
      .exec();
    return deleted ? deleted.auditSequence + 1 : null;
  }

  async list(input: {
    readonly afterAssetId?: string;
    readonly limit: number;
    readonly assetTypeId?: string;
    readonly lifecycleState?: 'ACTIVE' | 'MAINTENANCE' | 'RETIRED';
    readonly assetIds?: readonly string[];
    readonly isPlaced?: boolean;
    readonly agentId?: string;
    readonly hasAgent?: boolean;
    readonly search?: string;
  }): Promise<{ readonly items: readonly Asset[]; readonly hasMore: boolean }> {
    const filter: Record<string, unknown> = {};
    const idFilter: Record<string, unknown> = {};
    if (input.afterAssetId) idFilter.$gt = input.afterAssetId;
    if (input.assetIds) idFilter.$in = input.assetIds;
    if (Object.keys(idFilter).length) filter.id = idFilter;
    if (input.assetTypeId) filter.assetTypeId = input.assetTypeId;
    if (input.lifecycleState) filter.lifecycleState = input.lifecycleState;
    if (input.agentId) {
      filter.agentId = input.agentId;
    } else if (input.hasAgent !== undefined) {
      filter.agentId = input.hasAgent
        ? { $type: 'string' }
        : { $exists: false };
    }
    if (input.search) {
      const escaped = input.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { serialNumber: { $regex: escaped, $options: 'i' } },
      ];
    }
    const found =
      input.isPlaced === undefined
        ? await this.assets
            .find(filter)
            .sort({ id: 1 })
            .limit(input.limit + 1)
            .lean()
            .exec()
        : await this.assets
            .aggregate<AssetDocument>([
              { $match: filter },
              { $sort: { id: 1 } },
              {
                $lookup: {
                  from: ASSET_TOPOLOGY_ASSET_LOCATION_COLLECTION,
                  let: { assetId: '$id' },
                  pipeline: [
                    {
                      $match: {
                        $expr: { $eq: ['$assetId', '$$assetId'] },
                        validTo: { $exists: false },
                      },
                    },
                    { $limit: 1 },
                  ],
                  as: 'activePlacement',
                },
              },
              {
                $match: {
                  'activePlacement.0': {
                    $exists: input.isPlaced,
                  },
                },
              },
              { $limit: input.limit + 1 },
              { $unset: 'activePlacement' },
            ])
            .exec();
    return {
      items: found.slice(0, input.limit).map(toAsset),
      hasMore: found.length > input.limit,
    };
  }
}

function toAsset(document: AssetDocument): Asset {
  return Asset.restore({
    ...document,
    agentId: document.agentId ?? null,
    hardware: document.hardware ?? null,
    discovery: document.discovery ?? null,
  });
}

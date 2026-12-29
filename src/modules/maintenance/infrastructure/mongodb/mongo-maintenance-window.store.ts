import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type {
  MaintenanceWindowMatch,
  MaintenanceWindowQueriesPort,
  MaintenanceWindowScopeType,
} from '../../contracts/maintenance-window-queries.port';
import {
  SCOPE_PRECEDENCE,
  type MaintenanceWindowRecord,
} from '../../domain/maintenance-window';
import {
  MAINTENANCE_WINDOW_MODEL,
  type MaintenanceWindowEntry,
} from './maintenance-window.schema';

@Injectable()
export class MongoMaintenanceWindowStore implements MaintenanceWindowQueriesPort {
  constructor(
    @InjectModel(MAINTENANCE_WINDOW_MODEL)
    private readonly model: Model<MaintenanceWindowEntry>,
  ) {}

  async create(
    record: MaintenanceWindowRecord,
  ): Promise<MaintenanceWindowRecord> {
    await this.model.create({
      windowId: record.windowId,
      title: record.title,
      reason: record.reason,
      scopeType: record.scopeType,
      scopeId: record.scopeId,
      startsAt: record.startsAt,
      endsAt: record.endsAt,
      cancelledAt: record.cancelledAt,
      cancelledBy: record.cancelledBy,
      cancelReason: record.cancelReason,
      createdBy: record.createdBy,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
    return record;
  }

  async getById(windowId: string): Promise<MaintenanceWindowRecord | null> {
    const doc = await this.model
      .findOne({ windowId })
      .lean<MaintenanceWindowEntry>()
      .exec();
    return doc ? toDomain(doc) : null;
  }

  async list(filter?: {
    readonly scopeType?: MaintenanceWindowScopeType;
    readonly scopeId?: string;
    readonly activeAt?: Date;
  }): Promise<readonly MaintenanceWindowRecord[]> {
    const query: Record<string, unknown> = {};
    if (filter?.scopeType) query.scopeType = filter.scopeType;
    if (filter?.scopeId) query.scopeId = filter.scopeId;
    if (filter?.activeAt) {
      query.cancelledAt = null;
      query.startsAt = { $lte: filter.activeAt };
      query.endsAt = { $gte: filter.activeAt };
    }
    const docs = await this.model
      .find(query)
      .sort({ startsAt: -1 })
      .limit(200)
      .lean<MaintenanceWindowEntry[]>()
      .exec();
    return docs.map(toDomain);
  }

  async update(
    record: MaintenanceWindowRecord,
  ): Promise<MaintenanceWindowRecord> {
    await this.model
      .updateOne(
        { windowId: record.windowId },
        {
          $set: {
            title: record.title,
            reason: record.reason,
            startsAt: record.startsAt,
            endsAt: record.endsAt,
            cancelledAt: record.cancelledAt,
            cancelledBy: record.cancelledBy,
            cancelReason: record.cancelReason,
            updatedAt: record.updatedAt,
          },
        },
      )
      .exec();
    return record;
  }

  async findActiveWindowForTarget(input: {
    readonly assetId?: string | null;
    readonly rackId?: string | null;
    readonly roomId?: string | null;
    readonly siteId?: string | null;
    readonly at: Date;
  }): Promise<MaintenanceWindowMatch | null> {
    const scopes: Array<{
      scopeType: MaintenanceWindowScopeType;
      scopeId: string;
    }> = [];
    if (input.assetId) {
      scopes.push({ scopeType: 'ASSET', scopeId: input.assetId });
    }
    if (input.rackId) {
      scopes.push({ scopeType: 'RACK', scopeId: input.rackId });
    }
    if (input.roomId) {
      scopes.push({ scopeType: 'ROOM', scopeId: input.roomId });
    }
    if (input.siteId) {
      scopes.push({ scopeType: 'SITE', scopeId: input.siteId });
    }
    if (scopes.length === 0) {
      return null;
    }

    const docs = await this.model
      .find({
        cancelledAt: null,
        startsAt: { $lte: input.at },
        endsAt: { $gte: input.at },
        $or: scopes,
      })
      .lean<MaintenanceWindowEntry[]>()
      .exec();

    if (docs.length === 0) {
      return null;
    }

    docs.sort(
      (a, b) =>
        SCOPE_PRECEDENCE[b.scopeType] - SCOPE_PRECEDENCE[a.scopeType] ||
        a.endsAt.getTime() - b.endsAt.getTime(),
    );
    const best = docs[0];
    return {
      windowId: best.windowId,
      title: best.title,
      scopeType: best.scopeType,
      scopeId: best.scopeId,
      startsAt: new Date(best.startsAt),
      endsAt: new Date(best.endsAt),
    };
  }
}

function toDomain(doc: MaintenanceWindowEntry): MaintenanceWindowRecord {
  return {
    windowId: doc.windowId,
    title: doc.title,
    reason: doc.reason ?? null,
    scopeType: doc.scopeType,
    scopeId: doc.scopeId,
    startsAt: new Date(doc.startsAt),
    endsAt: new Date(doc.endsAt),
    cancelledAt: doc.cancelledAt ? new Date(doc.cancelledAt) : null,
    cancelledBy: doc.cancelledBy ?? null,
    cancelReason: doc.cancelReason ?? null,
    createdBy: doc.createdBy,
    createdAt: new Date(doc.createdAt),
    updatedAt: new Date(doc.updatedAt),
  };
}

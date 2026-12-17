import {
  FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR,
  FLEET_AUDIT_AGENT_ID_FIELD,
  FLEET_AUDIT_PRODUCER,
  FLEET_AUDIT_REVISION_ID_FIELD,
} from '@modules/agent-management/contracts';
import type { AuditRecordStorePort } from '../../application/ports/audit-record-store.port';
import type { AuditRecordQueryStorePort } from '../../application/ports/audit-record-query-store.port';
import type { AuditRecord } from '../../domain/audit-record';
import {
  GENESIS_AUDIT_HASH,
  computeAuditEntryHash,
} from '../../domain/audit-hash-chain';
import type {
  AuditEventListQuery,
  AuditEventPage,
  AuditRecordView,
} from '../../domain/audit-query';

interface MongoAuditRecordDocument extends AuditRecord {
  readonly createdAt: Date;
}

interface MongoAuditRecordListQuery {
  sort(sort: Record<string, 1 | -1>): MongoAuditRecordListQuery;
  limit(amount: number): MongoAuditRecordListQuery;
  lean(): { exec(): Promise<readonly MongoAuditRecordDocument[]> };
}

interface MongoAuditRecordSingleQuery {
  lean(): { exec(): Promise<MongoAuditRecordDocument | null> };
}

/** Narrow append-only model surface provided by Mongoose injection. */
export interface MongoAuditRecordModel {
  create(records: readonly AuditRecord[]): Promise<unknown>;
  find(filter: Record<string, unknown>): MongoAuditRecordListQuery;
  findOne(filter: Record<string, unknown>): MongoAuditRecordSingleQuery;
}

/** Mongo persistence adapter with event-ID uniqueness as the idempotency guard. */
export class MongoAuditRecordStore
  implements AuditRecordStorePort, AuditRecordQueryStorePort
{
  private chainQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly auditModel: MongoAuditRecordModel) {}

  async appendIfAbsent(record: AuditRecord): Promise<'inserted' | 'duplicate'> {
    const run = this.chainQueue.then(
      async (): Promise<'inserted' | 'duplicate'> => {
        try {
          const latest = await this.findLatestChained();
          const chainSeq =
            typeof latest?.chainSeq === 'number' ? latest.chainSeq + 1 : 1;
          const prevHash = latest?.entryHash ?? GENESIS_AUDIT_HASH;
          const entryHash = computeAuditEntryHash(record, chainSeq, prevHash);
          const chainedRecord: AuditRecord = {
            ...record,
            chainSeq,
            prevHash,
            entryHash,
          };
          await this.auditModel.create([chainedRecord]);
          return 'inserted';
        } catch (error: unknown) {
          if (this.isDuplicateKeyError(error)) {
            return 'duplicate';
          }
          throw error;
        }
      },
    );
    this.chainQueue = run.catch(() => undefined);
    return run;
  }

  async listChainedForVerification(
    limit = 5000,
  ): Promise<readonly AuditRecordView[]> {
    const documents = await this.auditModel
      .find({ chainSeq: { $exists: true } })
      .sort({ chainSeq: 1 })
      .limit(limit)
      .lean()
      .exec();
    return documents.map(toAuditRecordView);
  }

  private async findLatestChained(): Promise<MongoAuditRecordDocument | null> {
    const query = this.auditModel.find({ chainSeq: { $exists: true } });
    if (!query || typeof query.sort !== 'function') {
      return null;
    }
    const docs = await query.sort({ chainSeq: -1 }).limit(1).lean().exec();
    return docs[0] ?? null;
  }

  async list(query: AuditEventListQuery): Promise<AuditEventPage> {
    const documents = await this.auditModel
      .find(buildAuditRecordFilter(query))
      .sort({ occurredAt: -1, eventId: -1 })
      .limit(query.pageSize + 1)
      .lean()
      .exec();
    const hasMore = documents.length > query.pageSize;
    const items = documents.slice(0, query.pageSize).map(toAuditRecordView);
    const last = items.at(-1);

    return {
      items,
      nextCursor:
        hasMore && last
          ? { occurredAt: last.occurredAt, eventId: last.eventId }
          : null,
    };
  }

  async getByEventId(eventId: string): Promise<AuditRecordView | null> {
    const document = await this.auditModel.findOne({ eventId }).lean().exec();
    return document ? toAuditRecordView(document) : null;
  }

  private isDuplicateKeyError(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 11000
    );
  }
}

function buildAuditRecordFilter(
  query: AuditEventListQuery,
): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  const occurredAt: { $gte?: Date; $lte?: Date } = {};
  if (query.filters.occurredFrom) {
    occurredAt.$gte = query.filters.occurredFrom;
  }
  if (query.filters.occurredTo) {
    occurredAt.$lte = query.filters.occurredTo;
  }
  if (Object.keys(occurredAt).length > 0) filter['occurredAt'] = occurredAt;
  if (query.filters.producer) filter['producer'] = query.filters.producer;
  if (query.filters.actorId) filter['actor.id'] = query.filters.actorId;
  if (query.filters.action) filter['action'] = query.filters.action;
  if (query.filters.resourceType) {
    filter['resource.type'] = query.filters.resourceType;
  }
  if (query.filters.resourceId)
    filter['resource.id'] = query.filters.resourceId;
  if (query.filters.requestId) {
    filter['context.request_id'] = query.filters.requestId;
  }
  const andConditions: Record<string, unknown>[] = [];
  if (query.filters.agentId) {
    andConditions.push(
      { producer: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.producer },
      {
        'resource.type': FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.resourceType,
      },
      {
        action: {
          $in: [...FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.actions],
        },
      },
      {
        changes: {
          $elemMatch: {
            field: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.agentIdField,
            after: query.filters.agentId,
          },
        },
      },
    );
  }
  if (query.filters.fleetAgentId) {
    andConditions.push(
      { producer: FLEET_AUDIT_PRODUCER },
      {
        changes: {
          $elemMatch: {
            field: FLEET_AUDIT_AGENT_ID_FIELD,
            after: query.filters.fleetAgentId,
          },
        },
      },
    );
  }
  if (query.filters.revisionId) {
    andConditions.push({
      changes: {
        $elemMatch: {
          field: FLEET_AUDIT_REVISION_ID_FIELD,
          after: query.filters.revisionId,
        },
      },
    });
  }
  if (andConditions.length > 0) {
    filter.$and = andConditions;
  }
  if (query.cursor) {
    filter.$or = [
      { occurredAt: { $lt: query.cursor.occurredAt } },
      {
        occurredAt: query.cursor.occurredAt,
        eventId: { $lt: query.cursor.eventId },
      },
    ];
  }
  return filter;
}

function toAuditRecordView(
  document: MongoAuditRecordDocument,
): AuditRecordView {
  return {
    eventId: document.eventId,
    eventType: document.eventType,
    eventVersion: document.eventVersion,
    producer: document.producer,
    actor: document.actor,
    action: document.action,
    resource: document.resource,
    occurredAt: document.occurredAt,
    recordedAt: document.createdAt,
    context: document.context,
    changes: document.changes,
    chainSeq: document.chainSeq,
    prevHash: document.prevHash,
    entryHash: document.entryHash,
  };
}

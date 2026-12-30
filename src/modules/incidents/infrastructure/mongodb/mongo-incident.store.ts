import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession } from 'mongoose';
import type { UnitOfWorkContext } from '@platform/events';
import type {
  IncidentIdempotencyRecord,
  IncidentListCursor,
  IncidentStorePort,
  ListIncidentsFilter,
  ListIncidentsPage,
} from '../../application/incident-store.port';
import {
  incidentSeverityRank,
  type IncidentEventRecord,
  type IncidentEventType,
  type IncidentLinkedAlert,
  type IncidentListSort,
  type IncidentRecord,
  type IncidentSeverity,
  type IncidentStatus,
  type IncidentTicketDraftRecord,
  type InvestigationReportRecord,
  type InvestigationRunRecord,
  type InvestigationRunStatus,
} from '../../domain/incident';
import {
  INCIDENT_EVENT_COUNTER_MODEL,
  INCIDENT_EVENT_MODEL,
  INCIDENT_IDEMPOTENCY_MODEL,
  INCIDENT_MODEL,
  INCIDENT_TICKET_DRAFT_MODEL,
  type IncidentEntry,
  type IncidentEventCounterEntry,
  type IncidentEventEntry,
  type IncidentIdempotencyEntry,
  type IncidentTicketDraftEntry,
} from './incident.schema';

interface LeanExec<TResult> {
  exec(): Promise<TResult>;
}

interface MongoIncidentQuery<TResult> {
  session(session: ClientSession): MongoIncidentQuery<TResult>;
  sort(fields: Record<string, 1 | -1>): MongoIncidentQuery<TResult>;
  limit(n: number): MongoIncidentQuery<TResult>;
  lean(): LeanExec<TResult>;
  exec(): Promise<TResult>;
}

interface IncidentModel {
  find(filter: Record<string, unknown>): MongoIncidentQuery<IncidentEntry[]>;
  findOne(
    filter: Record<string, unknown>,
  ): MongoIncidentQuery<IncidentEntry | null>;
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: {
      readonly upsert?: boolean;
      readonly returnDocument?: 'after' | 'before';
      readonly session?: ClientSession;
    },
  ): MongoIncidentQuery<IncidentEntry | null>;
}

interface DraftModel {
  find(
    filter: Record<string, unknown>,
  ): MongoIncidentQuery<IncidentTicketDraftEntry[]>;
  findOne(
    filter: Record<string, unknown>,
  ): MongoIncidentQuery<IncidentTicketDraftEntry | null>;
  create(
    docs: readonly IncidentTicketDraftEntry[],
    options?: { readonly session?: ClientSession },
  ): Promise<IncidentTicketDraftEntry[]>;
}

interface EventModel {
  find(
    filter: Record<string, unknown>,
  ): MongoIncidentQuery<IncidentEventEntry[]>;
  create(
    docs: readonly IncidentEventEntry[],
    options?: { readonly session?: ClientSession },
  ): Promise<IncidentEventEntry[]>;
}

interface CounterModel {
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: {
      readonly upsert?: boolean;
      readonly returnDocument?: 'after' | 'before';
      readonly session?: ClientSession;
    },
  ): MongoIncidentQuery<IncidentEventCounterEntry | null>;
}

interface IdempotencyModel {
  findOne(
    filter: Record<string, unknown>,
  ): MongoIncidentQuery<IncidentIdempotencyEntry | null>;
  create(
    docs: readonly IncidentIdempotencyEntry[],
    options?: { readonly session?: ClientSession },
  ): Promise<IncidentIdempotencyEntry[]>;
}

const ACTIVE_STATUSES: readonly IncidentStatus[] = [
  'CANDIDATE',
  'OPEN',
  'INVESTIGATING',
  'REMEDIATING',
  'VERIFYING',
];

@Injectable()
export class MongoIncidentStore implements IncidentStorePort {
  constructor(
    @InjectModel(INCIDENT_MODEL)
    private readonly incidents: IncidentModel,
    @InjectModel(INCIDENT_TICKET_DRAFT_MODEL)
    private readonly drafts: DraftModel,
    @InjectModel(INCIDENT_EVENT_MODEL)
    private readonly events: EventModel,
    @InjectModel(INCIDENT_EVENT_COUNTER_MODEL)
    private readonly counters: CounterModel,
    @InjectModel(INCIDENT_IDEMPOTENCY_MODEL)
    private readonly idempotency: IdempotencyModel,
  ) {}

  async acquireCorrelationLock(
    scopeKey: string,
    context: UnitOfWorkContext,
  ): Promise<void> {
    const session = context as unknown as ClientSession;
    await this.counters
      .findOneAndUpdate(
        { _id: `incident_correlation_lock:${scopeKey}` },
        { $inc: { seq: 1 } },
        { upsert: true, returnDocument: 'after', session },
      )
      .lean()
      .exec();
  }

  async findById(
    incidentId: string,
    context?: UnitOfWorkContext,
  ): Promise<IncidentRecord | null> {
    let query = this.incidents.findOne({ incidentId });
    if (context) {
      query = query.session(context as unknown as ClientSession);
    }
    const found = await query.lean().exec();
    return found ? toIncidentRecord(found) : null;
  }

  async findByAlertFingerprint(
    fingerprint: string,
    context?: UnitOfWorkContext,
  ): Promise<IncidentRecord | null> {
    let query = this.incidents
      .findOne({
        'alerts.fingerprint': fingerprint,
        status: { $in: [...ACTIVE_STATUSES] },
      })
      .sort({ updatedAt: -1 });
    if (context) {
      query = query.session(context as unknown as ClientSession);
    }
    const found = await query.lean().exec();
    return found ? toIncidentRecord(found) : null;
  }

  async findActiveWithinWindow(
    cutoff: Date,
    context?: UnitOfWorkContext,
  ): Promise<readonly IncidentRecord[]> {
    let query = this.incidents
      .find({
        status: { $in: [...ACTIVE_STATUSES] },
        lastAlertAt: { $gte: cutoff },
      })
      .sort({ updatedAt: -1 });
    if (context) {
      query = query.session(context as unknown as ClientSession);
    }
    const docs = await query.lean().exec();
    return docs.map(toIncidentRecord);
  }

  async listIncidents(filter: ListIncidentsFilter): Promise<ListIncidentsPage> {
    const sort: IncidentListSort = filter.sort ?? 'incident_id_asc';
    const andConditions: Record<string, unknown>[] = [];

    if (filter.status) {
      andConditions.push({ status: filter.status });
    }
    if (filter.severity) {
      andConditions.push({ severity: filter.severity });
    }
    if (filter.siteId) {
      andConditions.push({ siteId: filter.siteId });
    }
    if (filter.roomId) {
      andConditions.push({ roomId: filter.roomId });
    }
    if (filter.rackId) {
      andConditions.push({ rackId: filter.rackId });
    }
    if (filter.assetRef) {
      andConditions.push({ assetRefs: filter.assetRef });
    }
    if (filter.from || filter.to) {
      const openedAtFilter: Record<string, Date> = {};
      if (filter.from) openedAtFilter.$gte = filter.from;
      if (filter.to) openedAtFilter.$lte = filter.to;
      andConditions.push({ openedAt: openedAtFilter });
    }
    if (filter.search) {
      const regex = { $regex: escapeRegex(filter.search), $options: 'i' };
      andConditions.push({
        $or: [
          { incidentId: regex },
          { title: regex },
          { rootAssetRef: regex },
          { assetRefs: regex },
        ],
      });
    }

    const cursor =
      filter.cursor ??
      (filter.afterIncidentId
        ? {
            sort: 'incident_id_asc' as const,
            incidentId: filter.afterIncidentId,
          }
        : undefined);
    if (cursor) {
      andConditions.push(buildIncidentCursorCondition(sort, cursor));
    }

    const queryFilter =
      andConditions.length === 0
        ? {}
        : andConditions.length === 1
          ? andConditions[0]
          : { $and: andConditions };

    const docs = await this.incidents
      .find(queryFilter)
      .sort(buildIncidentSortSpec(sort))
      .limit(filter.pageSize + 1)
      .lean()
      .exec();

    const hasNext = docs.length > filter.pageSize;
    const pageDocs = hasNext ? docs.slice(0, filter.pageSize) : docs;
    const incidents = pageDocs.map(toIncidentRecord);
    const last = incidents[incidents.length - 1];
    const nextCursor =
      hasNext && last ? buildNextIncidentCursor(sort, last) : null;

    return {
      incidents,
      nextCursorIncidentId: hasNext && last ? last.incidentId : null,
      nextCursor,
    };
  }

  async saveIncident(
    incident: IncidentRecord,
    context: UnitOfWorkContext,
  ): Promise<IncidentRecord> {
    const session = context as unknown as ClientSession;
    const updated = await this.incidents
      .findOneAndUpdate(
        { incidentId: incident.incidentId },
        {
          $set: {
            title: incident.title,
            status: incident.status,
            severity: incident.severity,
            severityRank: incidentSeverityRank(incident.severity),
            derivedSeverity: incident.derivedSeverity,
            severityOverridden: incident.severityOverridden,
            siteId: incident.siteId,
            roomId: incident.roomId,
            rackId: incident.rackId ?? null,
            rootAssetRef: incident.rootAssetRef,
            assetRefs: [...incident.assetRefs],
            targetKeys: [...incident.targetKeys],
            alerts: incident.alerts.map((alert) => ({
              ...alert,
              labels: { ...alert.labels },
            })),
            investigations: incident.investigations.map((inv) => ({ ...inv })),
            investigationRuns: incident.investigationRuns.map((run) => ({
              ...run,
            })),
            maintenanceActivityIds: [...incident.maintenanceActivityIds],
            ticketId: incident.ticketId,
            recoveryObserved: incident.recoveryObserved,
            dismissReason: incident.dismissReason,
            resolutionSummary: incident.resolutionSummary,
            closureNote: incident.closureNote,
            openedAt: incident.openedAt,
            lastAlertAt: incident.lastAlertAt,
            updatedAt: incident.updatedAt,
          },
          $setOnInsert: {
            incidentId: incident.incidentId,
          },
          $inc: { auditSequence: 1 },
        },
        { upsert: true, returnDocument: 'after', session },
      )
      .lean()
      .exec();

    if (!updated) {
      throw new Error(`Failed to persist Incident "${incident.incidentId}"`);
    }
    return toIncidentRecord(updated);
  }

  async saveTicketDraft(
    draft: IncidentTicketDraftRecord,
    context: UnitOfWorkContext,
  ): Promise<IncidentTicketDraftRecord> {
    const session = context as unknown as ClientSession;
    const [created] = await this.drafts.create(
      [
        {
          draftId: draft.draftId,
          revision: draft.revision,
          incidentId: draft.incidentId,
          title: draft.title,
          description: draft.description,
          assetIds: [...draft.assetIds],
          createdAt: draft.createdAt,
        },
      ],
      { session },
    );
    return toDraftRecord(created);
  }

  async findTicketDraft(
    draftId: string,
    revision: string,
    context?: UnitOfWorkContext,
  ): Promise<IncidentTicketDraftRecord | null> {
    let query = this.drafts.findOne({ draftId, revision });
    if (context) {
      query = query.session(context as unknown as ClientSession);
    }
    const found = await query.lean().exec();
    return found ? toDraftRecord(found) : null;
  }

  async listTicketDraftsByIncident(
    incidentId: string,
    limit = 100,
    context?: UnitOfWorkContext,
  ): Promise<readonly IncidentTicketDraftRecord[]> {
    let query = this.drafts
      .find({ incidentId })
      .sort({ createdAt: -1 })
      .limit(limit);
    if (context) {
      query = query.session(context as unknown as ClientSession);
    }
    const docs = await query.lean().exec();
    return docs.map(toDraftRecord);
  }

  async appendEvent(
    event: {
      readonly eventId: string;
      readonly type: IncidentEventType;
      readonly incidentId: string;
      readonly occurredAt: Date;
      readonly payload: Readonly<Record<string, unknown>>;
    },
    context: UnitOfWorkContext,
  ): Promise<IncidentEventRecord> {
    const session = context as unknown as ClientSession;
    const counter = await this.counters
      .findOneAndUpdate(
        { _id: 'incident_event_seq' },
        { $inc: { seq: 1 } },
        { upsert: true, returnDocument: 'after', session },
      )
      .lean()
      .exec();

    const seq = counter?.seq ?? 1;
    const [created] = await this.events.create(
      [
        {
          seq,
          eventId: event.eventId,
          type: event.type,
          incidentId: event.incidentId,
          occurredAt: event.occurredAt,
          payload: { ...event.payload },
        },
      ],
      { session },
    );

    return toEventRecord(created);
  }

  async listEventsAfter(
    afterSeq: number,
    limit = 100,
  ): Promise<readonly IncidentEventRecord[]> {
    const docs = await this.events
      .find({ seq: { $gt: afterSeq } })
      .sort({ seq: 1 })
      .limit(limit)
      .lean()
      .exec();
    return docs.map(toEventRecord);
  }

  async findIdempotency(
    key: string,
    context?: UnitOfWorkContext,
  ): Promise<IncidentIdempotencyRecord | null> {
    let query = this.idempotency.findOne({ key });
    if (context) {
      query = query.session(context as unknown as ClientSession);
    }
    const found = await query.lean().exec();
    if (!found) {
      return null;
    }
    return {
      key: found.key,
      operation: found.operation,
      payloadHash: found.payloadHash,
      responsePayload: found.responsePayload,
    };
  }

  async saveIdempotency(
    record: IncidentIdempotencyRecord,
    context: UnitOfWorkContext,
  ): Promise<void> {
    const session = context as unknown as ClientSession;
    await this.idempotency.create(
      [
        {
          key: record.key,
          operation: record.operation,
          payloadHash: record.payloadHash,
          responsePayload: { ...record.responsePayload },
          createdAt: new Date(),
        },
      ],
      { session },
    );
  }
}

function toIncidentRecord(doc: IncidentEntry): IncidentRecord {
  return {
    incidentId: doc.incidentId,
    title: doc.title,
    status: doc.status as IncidentStatus,
    severity: doc.severity as IncidentSeverity,
    derivedSeverity: doc.derivedSeverity as IncidentSeverity,
    severityOverridden: Boolean(doc.severityOverridden),
    siteId: doc.siteId ?? null,
    roomId: doc.roomId ?? null,
    rackId: doc.rackId ?? null,
    rootAssetRef: doc.rootAssetRef ?? null,
    assetRefs: doc.assetRefs ?? [],
    targetKeys: doc.targetKeys ?? [],
    alerts: (doc.alerts ?? []).map(toLinkedAlert),
    investigations: (doc.investigations ??
      []) as unknown as InvestigationReportRecord[],
    investigationRuns: (doc.investigationRuns ?? []).map((raw) => ({
      investigationId:
        typeof raw.investigationId === 'string' ? raw.investigationId : '',
      status: (typeof raw.status === 'string'
        ? raw.status
        : 'REQUESTED') as InvestigationRunStatus,
      requestedAt:
        typeof raw.requestedAt === 'string'
          ? raw.requestedAt
          : new Date().toISOString(),
      completedAt: typeof raw.completedAt === 'string' ? raw.completedAt : null,
      failureCode: typeof raw.failureCode === 'string' ? raw.failureCode : null,
    })) satisfies InvestigationRunRecord[],
    maintenanceActivityIds: doc.maintenanceActivityIds ?? [],
    ticketId: doc.ticketId ?? null,
    recoveryObserved: Boolean(doc.recoveryObserved),
    dismissReason: doc.dismissReason ?? null,
    resolutionSummary: doc.resolutionSummary ?? null,
    closureNote: doc.closureNote ?? null,
    openedAt:
      doc.openedAt instanceof Date ? doc.openedAt : new Date(doc.openedAt),
    lastAlertAt:
      doc.lastAlertAt instanceof Date
        ? doc.lastAlertAt
        : new Date(doc.lastAlertAt),
    updatedAt:
      doc.updatedAt instanceof Date ? doc.updatedAt : new Date(doc.updatedAt),
    auditSequence: doc.auditSequence ?? 1,
  };
}

function toLinkedAlert(raw: Record<string, unknown>): IncidentLinkedAlert {
  const startsAtRaw = raw.startsAt as Date | string;
  const endsAtRaw = raw.endsAt as Date | string | null | undefined;
  const lastSeenRaw = raw.lastSeenAt as Date | string;
  return {
    alertId: typeof raw.alertId === 'string' ? raw.alertId : '',
    fingerprint: typeof raw.fingerprint === 'string' ? raw.fingerprint : '',
    ruleUid: typeof raw.ruleUid === 'string' ? raw.ruleUid : 'unknown-rule',
    signalClass: (raw.signalClass ??
      'metric') as IncidentLinkedAlert['signalClass'],
    assetRef: typeof raw.assetRef === 'string' ? raw.assetRef : null,
    linkStatus: (raw.linkStatus ??
      'UNRESOLVED') as IncidentLinkedAlert['linkStatus'],
    severity: (raw.severity ?? 'MEDIUM') as IncidentSeverity,
    status: (raw.status ?? 'firing') as 'firing' | 'resolved',
    startsAt: startsAtRaw instanceof Date ? startsAtRaw : new Date(startsAtRaw),
    endsAt:
      endsAtRaw === null || endsAtRaw === undefined
        ? null
        : endsAtRaw instanceof Date
          ? endsAtRaw
          : new Date(endsAtRaw),
    lastSeenAt:
      lastSeenRaw instanceof Date ? lastSeenRaw : new Date(lastSeenRaw),
    occurrenceCount:
      typeof raw.occurrenceCount === 'number' ? raw.occurrenceCount : 1,
    labels: (raw.labels as Record<string, string> | undefined) ?? {},
  };
}

function toDraftRecord(
  doc: IncidentTicketDraftEntry,
): IncidentTicketDraftRecord {
  return {
    draftId: doc.draftId,
    revision: doc.revision,
    incidentId: doc.incidentId,
    title: doc.title,
    description: doc.description,
    assetIds: doc.assetIds ?? [],
    createdAt:
      doc.createdAt instanceof Date ? doc.createdAt : new Date(doc.createdAt),
  };
}

function toEventRecord(doc: IncidentEventEntry): IncidentEventRecord {
  return {
    seq: doc.seq,
    eventId: doc.eventId,
    type: doc.type as IncidentEventType,
    incidentId: doc.incidentId,
    occurredAt:
      doc.occurredAt instanceof Date
        ? doc.occurredAt
        : new Date(doc.occurredAt),
    payload: doc.payload ?? {},
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildIncidentSortSpec(sort: IncidentListSort): Record<string, 1 | -1> {
  switch (sort) {
    case 'opened_at_desc':
      return { openedAt: -1, incidentId: -1 };
    case 'opened_at_asc':
      return { openedAt: 1, incidentId: 1 };
    case 'updated_at_desc':
      return { updatedAt: -1, incidentId: -1 };
    case 'severity_desc':
      return { severityRank: -1, openedAt: -1, incidentId: -1 };
    case 'incident_id_asc':
    default:
      return { incidentId: 1 };
  }
}

function buildIncidentCursorCondition(
  sort: IncidentListSort,
  cursor: IncidentListCursor,
): Record<string, unknown> {
  if (sort === 'opened_at_desc' && cursor.timestamp) {
    return {
      $or: [
        { openedAt: { $lt: cursor.timestamp } },
        { openedAt: cursor.timestamp, incidentId: { $lt: cursor.incidentId } },
      ],
    };
  }
  if (sort === 'opened_at_asc' && cursor.timestamp) {
    return {
      $or: [
        { openedAt: { $gt: cursor.timestamp } },
        { openedAt: cursor.timestamp, incidentId: { $gt: cursor.incidentId } },
      ],
    };
  }
  if (sort === 'updated_at_desc' && cursor.timestamp) {
    return {
      $or: [
        { updatedAt: { $lt: cursor.timestamp } },
        { updatedAt: cursor.timestamp, incidentId: { $lt: cursor.incidentId } },
      ],
    };
  }
  if (
    sort === 'severity_desc' &&
    cursor.severityRank !== undefined &&
    cursor.timestamp
  ) {
    return {
      $or: [
        { severityRank: { $lt: cursor.severityRank } },
        {
          severityRank: cursor.severityRank,
          openedAt: { $lt: cursor.timestamp },
        },
        {
          severityRank: cursor.severityRank,
          openedAt: cursor.timestamp,
          incidentId: { $lt: cursor.incidentId },
        },
      ],
    };
  }
  return { incidentId: { $gt: cursor.incidentId } };
}

function buildNextIncidentCursor(
  sort: IncidentListSort,
  last: IncidentRecord,
): IncidentListCursor {
  switch (sort) {
    case 'opened_at_desc':
    case 'opened_at_asc':
      return { sort, incidentId: last.incidentId, timestamp: last.openedAt };
    case 'updated_at_desc':
      return { sort, incidentId: last.incidentId, timestamp: last.updatedAt };
    case 'severity_desc':
      return {
        sort,
        incidentId: last.incidentId,
        timestamp: last.openedAt,
        severityRank: incidentSeverityRank(last.severity),
      };
    case 'incident_id_asc':
    default:
      return { sort: 'incident_id_asc', incidentId: last.incidentId };
  }
}

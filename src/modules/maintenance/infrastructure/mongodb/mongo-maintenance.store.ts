import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession } from 'mongoose';
import type { UnitOfWorkContext } from '@platform/events';
import type {
  ListMaintenanceFilter,
  ListMaintenancePage,
  MaintenanceIdempotencyRecord,
  MaintenanceStorePort,
} from '../../application/maintenance-store.port';
import type {
  MaintenanceOutcome,
  MaintenanceStatus,
  MaintenanceStepStatus,
} from '../../contracts/v1/maintenance-activity.v1';
import type {
  MaintenanceActivityRecord,
  MaintenanceEvidenceRefRecord,
  MaintenanceQrVerificationRecord,
  MaintenanceStepRecord,
} from '../../domain/maintenance-activity';
import {
  MAINTENANCE_ACTIVITY_MODEL,
  MAINTENANCE_IDEMPOTENCY_MODEL,
  type MaintenanceActivityEntry,
  type MaintenanceIdempotencyEntry,
} from './maintenance-activity.schema';

interface LeanExec<TResult> {
  exec(): Promise<TResult>;
}

interface MongoQuery<TResult> {
  session(session: ClientSession): MongoQuery<TResult>;
  sort(fields: Record<string, 1 | -1>): MongoQuery<TResult>;
  limit(n: number): MongoQuery<TResult>;
  lean(): LeanExec<TResult>;
  exec(): Promise<TResult>;
}

interface MaintenanceModel {
  find(filter: Record<string, unknown>): MongoQuery<MaintenanceActivityEntry[]>;
  findOne(
    filter: Record<string, unknown>,
  ): MongoQuery<MaintenanceActivityEntry | null>;
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: {
      readonly upsert?: boolean;
      readonly returnDocument?: 'after' | 'before';
      readonly session?: ClientSession;
    },
  ): MongoQuery<MaintenanceActivityEntry | null>;
  countDocuments(
    filter: Record<string, unknown>,
    options?: { readonly session?: ClientSession },
  ): LeanExec<number>;
}

interface IdempotencyModel {
  findOne(
    filter: Record<string, unknown>,
  ): MongoQuery<MaintenanceIdempotencyEntry | null>;
  create(
    docs: readonly MaintenanceIdempotencyEntry[],
    options?: { readonly session?: ClientSession },
  ): Promise<MaintenanceIdempotencyEntry[]>;
}

@Injectable()
export class MongoMaintenanceStore implements MaintenanceStorePort {
  constructor(
    @InjectModel(MAINTENANCE_ACTIVITY_MODEL)
    private readonly model: MaintenanceModel,
    @InjectModel(MAINTENANCE_IDEMPOTENCY_MODEL)
    private readonly idempotency: IdempotencyModel,
  ) {}

  async findById(
    activityId: string,
    context?: UnitOfWorkContext,
  ): Promise<MaintenanceActivityRecord | null> {
    let query = this.model.findOne({ activityId });
    if (context) {
      query = query.session(context as unknown as ClientSession);
    }
    const found = await query.lean().exec();
    return found ? toRecord(found) : null;
  }

  async save(
    activity: MaintenanceActivityRecord,
    context: UnitOfWorkContext,
  ): Promise<MaintenanceActivityRecord> {
    const session = context as unknown as ClientSession;
    const saved = await this.model
      .findOneAndUpdate(
        { activityId: activity.activityId },
        {
          $set: {
            title: activity.title,
            description: activity.description,
            status: activity.status,
            assetIds: [...activity.assetIds],
            requiresAssetLock: activity.requiresAssetLock,
            steps: activity.steps.map(toStepDoc),
            qrVerifications: (activity.qrVerifications ?? []).map(
              toQrVerificationDoc,
            ),
            evidenceRefs: (activity.evidenceRefs ?? []).map(toEvidenceRefDoc),
            outcome: activity.outcome,
            outcomeNote: activity.outcomeNote,
            abortReason: activity.abortReason,
            cancelReason: activity.cancelReason,
            assignedTo: activity.assignedTo,
            maintenanceWindowId: activity.maintenanceWindowId,
            scheduledStartAtUtc: activity.scheduledStartAtUtc,
            scheduledEndAtUtc: activity.scheduledEndAtUtc,
            dueAtUtc: activity.dueAtUtc,
            startedBy: activity.startedBy,
            completedBy: activity.completedBy,
            startedAt: activity.startedAt,
            completedAt: activity.completedAt,
            updatedAt: activity.updatedAt,
          },
          $setOnInsert: {
            activityId: activity.activityId,
            ticketId: activity.ticketId,
            incidentId: activity.incidentId,
            scheduleId: activity.scheduleId,
            occurrenceId: activity.occurrenceId,
            createdBy: activity.createdBy,
            createdAt: activity.createdAt,
          },
          $inc: { auditSequence: 1 },
        },
        { upsert: true, returnDocument: 'after', session },
      )
      .lean()
      .exec();

    if (!saved) {
      throw new Error(
        `Failed to persist Maintenance Activity '${activity.activityId}'`,
      );
    }
    return toRecord(saved);
  }

  async list(filter: ListMaintenanceFilter): Promise<ListMaintenancePage> {
    const query: Record<string, unknown> = {};
    if (filter.afterActivityId) {
      query.activityId = { $gt: filter.afterActivityId };
    }
    if (filter.ticketId !== undefined) {
      query.ticketId = filter.ticketId;
    }
    if (filter.incidentId) {
      query.incidentId = filter.incidentId;
    }
    if (filter.status) {
      query.status = filter.status;
    }
    if (filter.assetId) {
      query.assetIds = filter.assetId;
    }
    if (filter.scheduleId) {
      query.scheduleId = filter.scheduleId;
    }
    if (filter.maintenanceWindowId) {
      query.maintenanceWindowId = filter.maintenanceWindowId;
    }
    if (filter.updatedFrom || filter.updatedTo) {
      const range: Record<string, Date> = {};
      if (filter.updatedFrom) {
        range.$gte = filter.updatedFrom;
      }
      if (filter.updatedTo) {
        range.$lte = filter.updatedTo;
      }
      query.updatedAt = range;
    }

    const docs = await this.model
      .find(query)
      .sort({ activityId: 1 })
      .limit(filter.pageSize + 1)
      .lean()
      .exec();

    const hasMore = docs.length > filter.pageSize;
    const pageDocs = hasMore ? docs.slice(0, filter.pageSize) : docs;
    return {
      activities: pageDocs.map(toRecord),
      nextCursorActivityId: hasMore
        ? pageDocs[pageDocs.length - 1].activityId
        : null,
    };
  }

  async countOtherInProgressLockingActivities(
    assetId: string,
    excludeActivityId: string,
    context?: UnitOfWorkContext,
  ): Promise<number> {
    const filter: Record<string, unknown> = {
      activityId: { $ne: excludeActivityId },
      status: 'IN_PROGRESS',
      requiresAssetLock: true,
      assetIds: assetId,
    };
    const options = context
      ? { session: context as unknown as ClientSession }
      : undefined;
    return this.model.countDocuments(filter, options).exec();
  }

  async hasActiveLockingActivity(
    assetId: string,
    context?: UnitOfWorkContext,
  ): Promise<boolean> {
    const count = await this.countOtherInProgressLockingActivities(
      assetId,
      '',
      context,
    );
    return count > 0;
  }

  async findIdempotency(
    key: string,
    context?: UnitOfWorkContext,
  ): Promise<MaintenanceIdempotencyRecord | null> {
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
    record: MaintenanceIdempotencyRecord,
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

function toStepDoc(step: MaintenanceStepRecord): Record<string, unknown> {
  return {
    stepId: step.stepId,
    title: step.title,
    runbookRef: step.runbookRef,
    status: step.status,
    note: step.note,
    recordedBy: step.recordedBy,
    recordedAt: step.recordedAt,
  };
}

function toStepRecord(raw: Record<string, unknown>): MaintenanceStepRecord {
  const recordedAtRaw = raw.recordedAt as Date | string | null | undefined;
  return {
    stepId: typeof raw.stepId === 'string' ? raw.stepId : '',
    title: typeof raw.title === 'string' ? raw.title : '',
    runbookRef: typeof raw.runbookRef === 'string' ? raw.runbookRef : null,
    status: (typeof raw.status === 'string'
      ? raw.status
      : 'PENDING') as MaintenanceStepStatus,
    note: typeof raw.note === 'string' ? raw.note : null,
    recordedBy: typeof raw.recordedBy === 'string' ? raw.recordedBy : null,
    recordedAt:
      recordedAtRaw === null || recordedAtRaw === undefined
        ? null
        : recordedAtRaw instanceof Date
          ? recordedAtRaw
          : new Date(recordedAtRaw),
  };
}

function toQrVerificationDoc(
  item: MaintenanceQrVerificationRecord,
): Record<string, unknown> {
  return {
    verificationId: item.verificationId,
    assetId: item.assetId,
    qrValue: item.qrValue,
    matched: item.matched,
    resolvedTargetType: item.resolvedTargetType,
    resolvedTargetId: item.resolvedTargetId,
    verifiedBy: item.verifiedBy,
    verifiedAt: item.verifiedAt,
  };
}

function toQrVerificationRecord(
  raw: Record<string, unknown>,
): MaintenanceQrVerificationRecord {
  const verifiedAtRaw = raw.verifiedAt as Date | string | undefined;
  return {
    verificationId:
      typeof raw.verificationId === 'string' ? raw.verificationId : '',
    assetId: typeof raw.assetId === 'string' ? raw.assetId : null,
    qrValue: typeof raw.qrValue === 'string' ? raw.qrValue : '',
    matched: Boolean(raw.matched),
    resolvedTargetType:
      raw.resolvedTargetType === 'asset' || raw.resolvedTargetType === 'rack'
        ? raw.resolvedTargetType
        : null,
    resolvedTargetId:
      typeof raw.resolvedTargetId === 'string' ? raw.resolvedTargetId : null,
    verifiedBy: typeof raw.verifiedBy === 'string' ? raw.verifiedBy : '',
    verifiedAt:
      verifiedAtRaw instanceof Date
        ? verifiedAtRaw
        : new Date(verifiedAtRaw ?? Date.now()),
  };
}

function toEvidenceRefDoc(
  item: MaintenanceEvidenceRefRecord,
): Record<string, unknown> {
  return {
    evidenceId: item.evidenceId,
    ref: item.ref,
    label: item.label,
    mediaType: item.mediaType,
    stepId: item.stepId,
    addedBy: item.addedBy,
    addedAt: item.addedAt,
  };
}

function toEvidenceRefRecord(
  raw: Record<string, unknown>,
): MaintenanceEvidenceRefRecord {
  const addedAtRaw = raw.addedAt as Date | string | undefined;
  return {
    evidenceId: typeof raw.evidenceId === 'string' ? raw.evidenceId : '',
    ref: typeof raw.ref === 'string' ? raw.ref : '',
    label: typeof raw.label === 'string' ? raw.label : null,
    mediaType: typeof raw.mediaType === 'string' ? raw.mediaType : null,
    stepId: typeof raw.stepId === 'string' ? raw.stepId : null,
    addedBy: typeof raw.addedBy === 'string' ? raw.addedBy : '',
    addedAt:
      addedAtRaw instanceof Date
        ? addedAtRaw
        : new Date(addedAtRaw ?? Date.now()),
  };
}

function toRecord(doc: MaintenanceActivityEntry): MaintenanceActivityRecord {
  return {
    activityId: doc.activityId,
    ticketId: doc.ticketId,
    incidentId: doc.incidentId ?? null,
    title: doc.title,
    description: doc.description ?? null,
    status: doc.status as MaintenanceStatus,
    assetIds: doc.assetIds ?? [],
    requiresAssetLock: Boolean(doc.requiresAssetLock),
    steps: (doc.steps ?? []).map(toStepRecord),
    qrVerifications: (doc.qrVerifications ?? []).map(toQrVerificationRecord),
    evidenceRefs: (doc.evidenceRefs ?? []).map(toEvidenceRefRecord),
    outcome: (doc.outcome ?? null) as MaintenanceOutcome | null,
    outcomeNote: doc.outcomeNote ?? null,
    abortReason: doc.abortReason ?? null,
    cancelReason: doc.cancelReason ?? null,
    assignedTo: doc.assignedTo ?? null,
    scheduleId: doc.scheduleId ?? null,
    occurrenceId: doc.occurrenceId ?? null,
    maintenanceWindowId: doc.maintenanceWindowId ?? null,
    scheduledStartAtUtc: toNullableDate(doc.scheduledStartAtUtc),
    scheduledEndAtUtc: toNullableDate(doc.scheduledEndAtUtc),
    dueAtUtc: toNullableDate(doc.dueAtUtc),
    createdBy: doc.createdBy,
    startedBy: doc.startedBy ?? null,
    completedBy: doc.completedBy ?? null,
    createdAt:
      doc.createdAt instanceof Date ? doc.createdAt : new Date(doc.createdAt),
    startedAt: doc.startedAt
      ? doc.startedAt instanceof Date
        ? doc.startedAt
        : new Date(doc.startedAt)
      : null,
    completedAt: doc.completedAt
      ? doc.completedAt instanceof Date
        ? doc.completedAt
        : new Date(doc.completedAt)
      : null,
    updatedAt:
      doc.updatedAt instanceof Date ? doc.updatedAt : new Date(doc.updatedAt),
    auditSequence: doc.auditSequence ?? 1,
  };
}

function toNullableDate(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) {
    return null;
  }
  return value instanceof Date ? value : new Date(value);
}

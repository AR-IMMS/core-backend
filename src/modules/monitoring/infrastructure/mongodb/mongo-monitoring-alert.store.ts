import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession } from 'mongoose';
import type { AssetRef } from '@modules/asset-topology';
import type { UnitOfWorkContext } from '@platform/events';
import type {
  AlertListCursor,
  ListAlertsFilter,
  ListAlertsPage,
  MonitoringAlertStorePort,
  UpdateAlertSuppressionInput,
  UpsertAlertInput,
  UpsertAlertResult,
  WebhookIdempotencyRecord,
} from '../../application/monitoring-alert-store.port';
import {
  alertSeverityRank,
  type AlertListSort,
  type NormalizedAlertRecord,
} from '../../domain/normalized-alert';
import {
  MONITORING_ALERT_MODEL,
  MONITORING_WEBHOOK_IDEMPOTENCY_MODEL,
  type MonitoringAlertEntry,
  type MonitoringWebhookIdempotencyEntry,
} from './monitoring-alert.schema';

interface LeanExec<TResult> {
  exec(): Promise<TResult>;
}

interface MongoAlertQuery<TResult> {
  session(session: ClientSession): MongoAlertQuery<TResult>;
  sort(fields: Record<string, 1 | -1>): MongoAlertQuery<TResult>;
  limit(n: number): MongoAlertQuery<TResult>;
  lean(): LeanExec<TResult>;
  exec(): Promise<TResult>;
}

interface AlertModel {
  find(
    filter: Record<string, unknown>,
  ): MongoAlertQuery<MonitoringAlertEntry[]>;
  findOne(
    filter: Record<string, unknown>,
  ): MongoAlertQuery<MonitoringAlertEntry | null>;
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: {
      readonly returnDocument?: 'after' | 'before';
      readonly session?: ClientSession;
    },
  ): MongoAlertQuery<MonitoringAlertEntry | null>;
  create(
    docs: readonly MonitoringAlertEntry[],
    options?: { readonly session?: ClientSession },
  ): Promise<MonitoringAlertEntry[]>;
}

interface IdempotencyModel {
  findOne(
    filter: Record<string, unknown>,
  ): MongoAlertQuery<MonitoringWebhookIdempotencyEntry | null>;
  create(
    docs: readonly MonitoringWebhookIdempotencyEntry[],
    options?: { readonly session?: ClientSession },
  ): Promise<MonitoringWebhookIdempotencyEntry[]>;
}

@Injectable()
export class MongoMonitoringAlertStore implements MonitoringAlertStorePort {
  constructor(
    @InjectModel(MONITORING_ALERT_MODEL)
    private readonly alerts: AlertModel,
    @InjectModel(MONITORING_WEBHOOK_IDEMPOTENCY_MODEL)
    private readonly idempotency: IdempotencyModel,
  ) {}

  async upsertAlert(
    input: UpsertAlertInput,
    context: UnitOfWorkContext,
  ): Promise<UpsertAlertResult> {
    const session = context as unknown as ClientSession;
    const isSuppressed = Boolean(input.suppressed);
    const suppressedFilter = isSuppressed
      ? { suppressed: true }
      : { suppressed: { $ne: true } };

    const existing =
      input.status === 'resolved'
        ? ((await this.alerts
            .findOne({
              fingerprint: input.fingerprint,
              status: 'firing',
              ...suppressedFilter,
            })
            .sort({ lastSeenAt: -1 })
            .session(session)
            .lean()
            .exec()) ??
          (await this.alerts
            .findOne({
              fingerprint: input.fingerprint,
              startsAt: input.startsAt,
              ...suppressedFilter,
            })
            .sort({ lastSeenAt: -1 })
            .session(session)
            .lean()
            .exec()))
        : await this.alerts
            .findOne({
              fingerprint: input.fingerprint,
              status: 'firing',
              ...suppressedFilter,
            })
            .sort({ lastSeenAt: -1 })
            .session(session)
            .lean()
            .exec();

    const severityRank = alertSeverityRank(input.severity);

    if (existing) {
      const updated = await this.alerts
        .findOneAndUpdate(
          { alertId: existing.alertId },
          {
            $set: {
              ruleUid: input.ruleUid,
              signalClass: input.signalClass,
              assetRef: input.assetRef,
              linkStatus: input.linkStatus,
              suppressionState: input.suppressionState,
              suppressedByWindowId: input.suppressedByWindowId,
              siteId: input.siteId,
              roomId: input.roomId,
              rackId: input.rackId,
              suppressed: isSuppressed,
              suppressionReason: input.suppressionReason ?? null,
              maintenanceWindowId:
                input.maintenanceWindowId ?? input.suppressedByWindowId ?? null,
              severity: input.severity,
              severityRank,
              status: input.status,
              endsAt: input.status === 'resolved' ? input.endsAt : null,
              lastSeenAt: input.lastSeenAt,
              labels: { ...input.labels },
            },
            $inc: { occurrenceCount: 1, auditSequence: 1 },
          },
          { returnDocument: 'after', session },
        )
        .lean()
        .exec();
      if (!updated) {
        throw new Error(
          `Failed to update normalized alert "${existing.alertId}"`,
        );
      }
      return {
        alert: toRecord(updated),
        deduplicated: true,
      };
    }

    const [created] = await this.alerts.create(
      [
        {
          alertId: input.alertId,
          source: input.source ?? 'grafana',
          fingerprint: input.fingerprint,
          ruleUid: input.ruleUid,
          signalClass: input.signalClass,
          assetRef: input.assetRef,
          linkStatus: input.linkStatus,
          suppressed: isSuppressed,
          suppressionReason: input.suppressionReason ?? null,
          maintenanceWindowId: input.maintenanceWindowId ?? null,
          incidentId: input.incidentId,
          suppressionState: input.suppressionState,
          suppressedByWindowId: input.suppressedByWindowId,
          siteId: input.siteId,
          roomId: input.roomId,
          rackId: input.rackId,
          severity: input.severity,
          severityRank,
          status: input.status,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          lastSeenAt: input.lastSeenAt,
          occurrenceCount: 1,
          labels: { ...input.labels },
          auditSequence: 1,
        },
      ],
      { session },
    );

    return {
      alert: toRecord(created),
      deduplicated: false,
    };
  }

  async resolveSuppressedAlert(
    input: UpsertAlertInput,
    context: UnitOfWorkContext,
  ): Promise<NormalizedAlertRecord | null> {
    const session = context as unknown as ClientSession;
    const existing =
      (await this.alerts
        .findOne({
          fingerprint: input.fingerprint,
          status: 'firing',
          suppressed: true,
        })
        .sort({ lastSeenAt: -1 })
        .session(session)
        .lean()
        .exec()) ??
      (await this.alerts
        .findOne({
          fingerprint: input.fingerprint,
          startsAt: input.startsAt,
          suppressed: true,
        })
        .sort({ lastSeenAt: -1 })
        .session(session)
        .lean()
        .exec());

    if (!existing) {
      return null;
    }

    const updated = await this.alerts
      .findOneAndUpdate(
        { alertId: existing.alertId },
        {
          $set: {
            ruleUid: input.ruleUid,
            signalClass: input.signalClass,
            assetRef: input.assetRef,
            linkStatus: input.linkStatus,
            severity: input.severity,
            status: 'resolved',
            endsAt: input.endsAt,
            lastSeenAt: input.lastSeenAt,
            labels: { ...input.labels },
          },
          $inc: { occurrenceCount: 1, auditSequence: 1 },
        },
        { returnDocument: 'after', session },
      )
      .lean()
      .exec();

    return updated ? toRecord(updated) : null;
  }

  async attachIncidentId(
    alertId: string,
    incidentId: string,
    context: UnitOfWorkContext,
  ): Promise<void> {
    const session = context as unknown as ClientSession;
    await this.alerts
      .findOneAndUpdate({ alertId }, { $set: { incidentId } }, { session })
      .lean()
      .exec();
  }

  async listFiringAlertsByWindow(
    windowId: string,
    context?: UnitOfWorkContext,
  ): Promise<readonly NormalizedAlertRecord[]> {
    let query = this.alerts
      .find({ suppressedByWindowId: windowId, status: 'firing' })
      .sort({ alertId: 1 });
    if (context) {
      query = query.session(context as unknown as ClientSession);
    }
    const docs = await query.lean().exec();
    return docs.map(toRecord);
  }

  async updateAlertSuppression(
    input: UpdateAlertSuppressionInput,
    context: UnitOfWorkContext,
  ): Promise<NormalizedAlertRecord> {
    const session = context as unknown as ClientSession;
    const updated = await this.alerts
      .findOneAndUpdate(
        { alertId: input.alertId },
        {
          $set: {
            suppressionState: input.suppressionState,
            suppressedByWindowId: input.suppressedByWindowId,
            suppressed: input.suppressionState !== 'NONE',
            suppressionReason:
              input.suppressionState === 'NONE' ? null : input.suppressionState,
            maintenanceWindowId: input.suppressedByWindowId,
          },
          $inc: { auditSequence: 1 },
        },
        { returnDocument: 'after', session },
      )
      .lean()
      .exec();
    if (!updated) {
      throw new Error(
        `Failed to update suppression for alert "${input.alertId}"`,
      );
    }
    return toRecord(updated);
  }

  async listAlerts(filter: ListAlertsFilter): Promise<ListAlertsPage> {
    const sort: AlertListSort = filter.sort ?? 'alert_id_asc';
    const andConditions: Record<string, unknown>[] = [];

    if (filter.incidentId !== undefined) {
      andConditions.push({ incidentId: filter.incidentId });
    }
    if (filter.status) {
      andConditions.push({ status: filter.status });
    }
    if (filter.linkStatus) {
      andConditions.push({ linkStatus: filter.linkStatus });
    }
    if (filter.signalClass) {
      andConditions.push({ signalClass: filter.signalClass });
    }
    if (filter.assetRef) {
      andConditions.push({ assetRef: filter.assetRef });
    }
    if (filter.suppressionState) {
      andConditions.push({ suppressionState: filter.suppressionState });
    } else if (filter.suppressed !== undefined) {
      andConditions.push({
        suppressionState: filter.suppressed ? { $ne: 'NONE' } : 'NONE',
      });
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
    if (filter.from || filter.to) {
      const startsAtFilter: Record<string, Date> = {};
      if (filter.from) startsAtFilter.$gte = filter.from;
      if (filter.to) startsAtFilter.$lte = filter.to;
      andConditions.push({ startsAt: startsAtFilter });
    }
    if (filter.search) {
      const pattern = escapeRegex(filter.search);
      const regex = { $regex: pattern, $options: 'i' };
      andConditions.push({
        $or: [
          { alertId: regex },
          { fingerprint: regex },
          { ruleUid: regex },
          { assetRef: regex },
        ],
      });
    }

    const cursor =
      filter.cursor ??
      (filter.afterAlertId
        ? { sort: 'alert_id_asc' as const, alertId: filter.afterAlertId }
        : undefined);
    if (cursor) {
      andConditions.push(buildAlertCursorCondition(sort, cursor));
    }

    const queryFilter =
      andConditions.length === 0
        ? {}
        : andConditions.length === 1
          ? andConditions[0]
          : { $and: andConditions };

    const docs = await this.alerts
      .find(queryFilter)
      .sort(buildAlertSortSpec(sort))
      .limit(filter.pageSize + 1)
      .lean()
      .exec();

    const hasNext = docs.length > filter.pageSize;
    const pageDocs = hasNext ? docs.slice(0, filter.pageSize) : docs;
    const alerts = pageDocs.map(toRecord);
    const last = alerts[alerts.length - 1];
    const nextCursor =
      hasNext && last ? buildNextAlertCursor(sort, last) : null;

    return {
      alerts,
      nextCursorAlertId: hasNext && last ? last.alertId : null,
      nextCursor,
    };
  }

  async findWebhookIdempotency(
    key: string,
    context?: UnitOfWorkContext,
  ): Promise<WebhookIdempotencyRecord | null> {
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
      payloadHash: found.payloadHash,
      result: {
        ...found.result,
        suppressed: found.result.suppressed ?? 0,
        ignored: found.result.ignored ?? 0,
      },
    };
  }

  async saveWebhookIdempotency(
    record: WebhookIdempotencyRecord,
    context: UnitOfWorkContext,
  ): Promise<void> {
    const session = context as unknown as ClientSession;
    await this.idempotency.create(
      [
        {
          key: record.key,
          payloadHash: record.payloadHash,
          result: record.result,
          createdAt: new Date(),
        },
      ],
      { session },
    );
  }
}

function toRecord(doc: MonitoringAlertEntry): NormalizedAlertRecord {
  return {
    alertId: doc.alertId,
    source: doc.source ?? 'grafana',
    fingerprint: doc.fingerprint,
    ruleUid: doc.ruleUid,
    signalClass: doc.signalClass,
    assetRef: (doc.assetRef as AssetRef | null) ?? null,
    linkStatus: doc.linkStatus,
    suppressed: Boolean(doc.suppressed),
    suppressionReason: doc.suppressionReason ?? null,
    maintenanceWindowId: doc.maintenanceWindowId ?? null,
    incidentId: doc.incidentId ?? null,
    suppressionState: doc.suppressionState ?? 'NONE',
    suppressedByWindowId: doc.suppressedByWindowId ?? null,
    siteId: doc.siteId ?? null,
    roomId: doc.roomId ?? null,
    rackId: doc.rackId ?? null,
    severity: doc.severity,
    status: doc.status,
    startsAt:
      doc.startsAt instanceof Date ? doc.startsAt : new Date(doc.startsAt),
    endsAt:
      doc.endsAt === null || doc.endsAt === undefined
        ? null
        : doc.endsAt instanceof Date
          ? doc.endsAt
          : new Date(doc.endsAt),
    lastSeenAt:
      doc.lastSeenAt instanceof Date
        ? doc.lastSeenAt
        : new Date(doc.lastSeenAt),
    occurrenceCount: doc.occurrenceCount,
    labels: doc.labels ?? {},
    auditSequence: doc.auditSequence ?? 1,
  };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildAlertSortSpec(sort: AlertListSort): Record<string, 1 | -1> {
  switch (sort) {
    case 'last_seen_at_desc':
      return { lastSeenAt: -1, alertId: -1 };
    case 'starts_at_desc':
      return { startsAt: -1, alertId: -1 };
    case 'severity_desc':
      return { severityRank: -1, lastSeenAt: -1, alertId: -1 };
    case 'alert_id_asc':
    default:
      return { alertId: 1 };
  }
}

function buildAlertCursorCondition(
  sort: AlertListSort,
  cursor: AlertListCursor,
): Record<string, unknown> {
  if (sort === 'last_seen_at_desc' && cursor.timestamp) {
    return {
      $or: [
        { lastSeenAt: { $lt: cursor.timestamp } },
        { lastSeenAt: cursor.timestamp, alertId: { $lt: cursor.alertId } },
      ],
    };
  }
  if (sort === 'starts_at_desc' && cursor.timestamp) {
    return {
      $or: [
        { startsAt: { $lt: cursor.timestamp } },
        { startsAt: cursor.timestamp, alertId: { $lt: cursor.alertId } },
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
          lastSeenAt: { $lt: cursor.timestamp },
        },
        {
          severityRank: cursor.severityRank,
          lastSeenAt: cursor.timestamp,
          alertId: { $lt: cursor.alertId },
        },
      ],
    };
  }
  return { alertId: { $gt: cursor.alertId } };
}

function buildNextAlertCursor(
  sort: AlertListSort,
  last: NormalizedAlertRecord,
): AlertListCursor {
  switch (sort) {
    case 'last_seen_at_desc':
      return { sort, alertId: last.alertId, timestamp: last.lastSeenAt };
    case 'starts_at_desc':
      return { sort, alertId: last.alertId, timestamp: last.startsAt };
    case 'severity_desc':
      return {
        sort,
        alertId: last.alertId,
        timestamp: last.lastSeenAt,
        severityRank: alertSeverityRank(last.severity),
      };
    case 'alert_id_asc':
    default:
      return { sort: 'alert_id_asc', alertId: last.alertId };
  }
}

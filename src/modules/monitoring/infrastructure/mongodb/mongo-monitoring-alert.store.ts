import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession } from 'mongoose';
import type { AssetRef } from '@modules/asset-topology';
import type { UnitOfWorkContext } from '@platform/events';
import type {
  ListAlertsFilter,
  ListAlertsPage,
  MonitoringAlertStorePort,
  UpsertAlertInput,
  UpsertAlertResult,
  WebhookIdempotencyRecord,
} from '../../application/monitoring-alert-store.port';
import type { NormalizedAlertRecord } from '../../domain/normalized-alert';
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
              suppressed: isSuppressed,
              suppressionReason: input.suppressionReason ?? null,
              maintenanceWindowId: input.maintenanceWindowId ?? null,
              severity: input.severity,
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
          severity: input.severity,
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

  async listAlerts(filter: ListAlertsFilter): Promise<ListAlertsPage> {
    const queryFilter: Record<string, unknown> = {};
    if (filter.afterAlertId) {
      queryFilter.alertId = { $gt: filter.afterAlertId };
    }
    if (filter.incidentId !== undefined) {
      queryFilter.incidentId = filter.incidentId;
    }
    if (filter.status) {
      queryFilter.status = filter.status;
    }
    if (filter.linkStatus) {
      queryFilter.linkStatus = filter.linkStatus;
    }
    if (filter.signalClass) {
      queryFilter.signalClass = filter.signalClass;
    }
    if (filter.assetRef) {
      queryFilter.assetRef = filter.assetRef;
    }
    if (filter.suppressed !== undefined) {
      queryFilter.suppressed = filter.suppressed ? true : { $ne: true };
    }

    const docs = await this.alerts
      .find(queryFilter)
      .sort({ alertId: 1 })
      .limit(filter.pageSize + 1)
      .lean()
      .exec();

    const hasNext = docs.length > filter.pageSize;
    const pageDocs = hasNext ? docs.slice(0, filter.pageSize) : docs;
    const last = pageDocs[pageDocs.length - 1];

    return {
      alerts: pageDocs.map(toRecord),
      nextCursorAlertId: hasNext && last ? last.alertId : null,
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

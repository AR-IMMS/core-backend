import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
  OUTBOX_WRITER_PORT,
  UNIT_OF_WORK_PORT,
  type OutboxWriterPort,
  type UnitOfWorkPort,
} from '@platform/events';
import {
  REALTIME_EVENT_PUBLISHER_PORT,
  type PlatformRealtimePublisherPort,
} from '@platform/realtime';
import { randomUUID } from 'node:crypto';
import type { MaintenanceWindowScopeType } from '../contracts/maintenance-window-queries.port';
import {
  deriveMaintenanceWindowStatus,
  validateMaintenanceWindowRange,
  type MaintenanceWindowRecord,
  type MaintenanceWindowStatus,
} from '../domain/maintenance-window';

export const MAINTENANCE_WINDOW_STORE = Symbol('MAINTENANCE_WINDOW_STORE');

export interface MaintenanceWindowStorePort {
  create(record: MaintenanceWindowRecord): Promise<MaintenanceWindowRecord>;
  getById(windowId: string): Promise<MaintenanceWindowRecord | null>;
  list(filter?: {
    readonly scopeType?: MaintenanceWindowScopeType;
    readonly scopeId?: string;
    readonly activeAt?: Date;
  }): Promise<readonly MaintenanceWindowRecord[]>;
  update(record: MaintenanceWindowRecord): Promise<MaintenanceWindowRecord>;
}

@Injectable()
export class MaintenanceWindowUseCases {
  constructor(
    @Inject(MAINTENANCE_WINDOW_STORE)
    private readonly store: MaintenanceWindowStorePort,
    @Inject(UNIT_OF_WORK_PORT)
    private readonly unitOfWork: UnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT)
    private readonly outbox: OutboxWriterPort,
    @Optional()
    @Inject(REALTIME_EVENT_PUBLISHER_PORT)
    private readonly realtime?: PlatformRealtimePublisherPort,
  ) {}

  async list(filter?: {
    readonly status?: MaintenanceWindowStatus;
    readonly scopeType?: MaintenanceWindowScopeType;
    readonly scopeId?: string;
    readonly activeAt?: Date;
  }): Promise<readonly MaintenanceWindowRecord[]> {
    const now = new Date();
    const records = await this.store.list({
      scopeType: filter?.scopeType,
      scopeId: filter?.scopeId,
      activeAt: filter?.activeAt,
    });
    if (!filter?.status) {
      return records;
    }
    return records.filter(
      (record) => deriveMaintenanceWindowStatus(record, now) === filter.status,
    );
  }

  async getById(windowId: string): Promise<MaintenanceWindowRecord> {
    const record = await this.store.getById(windowId);
    if (!record) {
      throw new NotFoundException(
        `Maintenance window "${windowId}" was not found`,
      );
    }
    return record;
  }

  async create(input: {
    readonly title: string;
    readonly reason?: string;
    readonly scopeType: MaintenanceWindowScopeType;
    readonly scopeId: string;
    readonly startsAt: Date;
    readonly endsAt: Date;
    readonly actorId: string;
  }): Promise<MaintenanceWindowRecord> {
    const rangeError = validateMaintenanceWindowRange(
      input.startsAt,
      input.endsAt,
    );
    if (rangeError) {
      throw new BadRequestException({ message: rangeError });
    }
    const now = new Date();
    const record: MaintenanceWindowRecord = {
      windowId: `mw-${randomUUID()}`,
      title: input.title.trim(),
      reason: input.reason?.trim() || null,
      scopeType: input.scopeType,
      scopeId: input.scopeId.trim(),
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      createdBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };

    const saved = await this.unitOfWork.run(async (ctx) => {
      const created = await this.store.create(record);
      await this.outbox.append(
        this.auditFact(
          created,
          input.actorId,
          'maintenance.window.created',
          now,
        ),
        ctx,
      );
      return created;
    });

    await this.emitRealtime('maintenance.window_created', saved, now);
    return saved;
  }

  async update(input: {
    readonly windowId: string;
    readonly title?: string;
    readonly reason?: string | null;
    readonly startsAt?: Date;
    readonly endsAt?: Date;
    readonly actorId: string;
  }): Promise<MaintenanceWindowRecord> {
    const existing = await this.getById(input.windowId);
    const now = new Date();
    const status = deriveMaintenanceWindowStatus(existing, now);
    if (status === 'CANCELLED' || status === 'COMPLETED') {
      throw new ConflictException(
        `Cannot update maintenance window in status ${status}`,
      );
    }
    const startsAt = input.startsAt ?? existing.startsAt;
    const endsAt = input.endsAt ?? existing.endsAt;
    const rangeError = validateMaintenanceWindowRange(startsAt, endsAt);
    if (rangeError) {
      throw new BadRequestException({ message: rangeError });
    }
    const updated: MaintenanceWindowRecord = {
      ...existing,
      title: input.title !== undefined ? input.title.trim() : existing.title,
      reason:
        input.reason !== undefined
          ? input.reason?.trim() || null
          : existing.reason,
      startsAt,
      endsAt,
      updatedAt: now,
    };

    const saved = await this.unitOfWork.run(async (ctx) => {
      const result = await this.store.update(updated);
      await this.outbox.append(
        this.auditFact(
          result,
          input.actorId,
          'maintenance.window.updated',
          now,
        ),
        ctx,
      );
      return result;
    });

    await this.emitRealtime('maintenance.window_updated', saved, now);
    return saved;
  }

  async cancel(input: {
    readonly windowId: string;
    readonly reason?: string;
    readonly actorId: string;
  }): Promise<MaintenanceWindowRecord> {
    const existing = await this.getById(input.windowId);
    const now = new Date();
    const status = deriveMaintenanceWindowStatus(existing, now);
    if (status === 'CANCELLED' || status === 'COMPLETED') {
      throw new ConflictException(
        `Cannot cancel maintenance window in status ${status}`,
      );
    }
    const cancelled: MaintenanceWindowRecord = {
      ...existing,
      cancelledAt: now,
      cancelledBy: input.actorId,
      cancelReason: input.reason?.trim() || null,
      updatedAt: now,
    };

    const saved = await this.unitOfWork.run(async (ctx) => {
      const result = await this.store.update(cancelled);
      await this.outbox.append(
        this.auditFact(
          result,
          input.actorId,
          'maintenance.window.cancelled',
          now,
        ),
        ctx,
      );
      return result;
    });

    await this.emitRealtime('maintenance.window_cancelled', saved, now);
    return saved;
  }

  private auditFact(
    record: MaintenanceWindowRecord,
    actorId: string,
    action: string,
    occurredAt: Date,
  ) {
    return {
      event_id: randomUUID(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: 'maintenance',
      occurred_at: occurredAt.toISOString(),
      resource: {
        type: 'maintenance.window',
        id: record.windowId,
        sequence: 1,
      },
      payload: {
        actor: { type: 'user', id: actorId },
        action,
        changes: [
          { field: 'scope_type', after: record.scopeType },
          { field: 'scope_id', after: record.scopeId },
          { field: 'starts_at', after: record.startsAt.toISOString() },
          { field: 'ends_at', after: record.endsAt.toISOString() },
        ],
      },
      context: {},
    };
  }

  private async emitRealtime(
    type: string,
    record: MaintenanceWindowRecord,
    now: Date,
  ): Promise<void> {
    if (!this.realtime) return;
    await this.realtime
      .publish({
        event_id: `${record.windowId}-${now.getTime()}-${type}`,
        topic: 'maintenance',
        type,
        occurred_at: now.toISOString(),
        entity_id: record.windowId,
        payload: {
          window_id: record.windowId,
          title: record.title,
          scope_type: record.scopeType,
          scope_id: record.scopeId,
          status: deriveMaintenanceWindowStatus(record, now),
          starts_at: record.startsAt.toISOString(),
          ends_at: record.endsAt.toISOString(),
        },
      })
      .catch(() => undefined);
  }
}

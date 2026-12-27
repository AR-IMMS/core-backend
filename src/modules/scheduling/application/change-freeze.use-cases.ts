import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
  OUTBOX_WRITER_PORT,
  UNIT_OF_WORK_PORT,
  type AuditFactV2,
  type OutboxWriterPort,
  type UnitOfWorkPort,
} from '@platform/events';
import {
  cancelChangeFreeze,
  createChangeFreeze,
} from '../domain/change-freeze';
import {
  SchedulingIdempotencyConflictError,
  SchedulingNotFoundError,
} from '../domain/scheduling.errors';
import type {
  ChangeFreezeStatus,
  SchedulingScopeType,
} from '../domain/scheduling.types';
import { serializeChangeFreeze } from './scheduling-serializer';
import type { SchedulingStorePort } from './scheduling-store.port';
import {
  SCHEDULING_CLOCK,
  SCHEDULING_ID_GENERATOR,
  SCHEDULING_STORE,
  type SchedulingActor,
} from './scheduling.tokens';

@Injectable()
export class ChangeFreezeUseCases {
  constructor(
    @Inject(SCHEDULING_STORE) private readonly store: SchedulingStorePort,
    @Inject(UNIT_OF_WORK_PORT) private readonly unitOfWork: UnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT) private readonly outbox: OutboxWriterPort,
    @Inject(SCHEDULING_CLOCK)
    private readonly now: () => Date = () => new Date(),
    @Inject(SCHEDULING_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
  ) {}

  async getById(freezeId: string) {
    const found = await this.store.findChangeFreezeById(freezeId);
    if (!found) {
      throw new SchedulingNotFoundError('ChangeFreeze', freezeId);
    }
    return serializeChangeFreeze(found);
  }

  async list(filter: {
    readonly afterFreezeId?: string;
    readonly pageSize: number;
    readonly status?: ChangeFreezeStatus;
    readonly fromUtc?: Date;
    readonly toUtc?: Date;
  }) {
    const page = await this.store.listChangeFreezes(filter);
    return {
      items: page.items.map(serializeChangeFreeze),
      nextCursor: page.nextCursor,
    };
  }

  async create(
    input: {
      readonly title: string;
      readonly reason: string;
      readonly scope_type: SchedulingScopeType;
      readonly scope_ids: readonly string[];
      readonly starts_at_utc: string;
      readonly ends_at_utc: string;
    },
    actor: SchedulingActor,
    idempotencyKey?: string,
  ) {
    const payloadHash = createHash('sha256')
      .update(JSON.stringify(input))
      .digest('hex');

    if (idempotencyKey) {
      const cached = await this.store.findIdempotency(
        idempotencyKey,
        'freeze.create',
      );
      if (cached) {
        if (cached.payloadHash !== payloadHash) {
          throw new SchedulingIdempotencyConflictError(idempotencyKey);
        }
        return cached.responsePayload;
      }
    }

    return this.unitOfWork.run(async (context) => {
      if (idempotencyKey) {
        const cachedInTx = await this.store.findIdempotency(
          idempotencyKey,
          'freeze.create',
          context,
        );
        if (cachedInTx) {
          if (cachedInTx.payloadHash !== payloadHash) {
            throw new SchedulingIdempotencyConflictError(idempotencyKey);
          }
          return cachedInTx.responsePayload;
        }
      }

      const currentNow = this.now();
      const freeze = createChangeFreeze({
        freezeId: `frz-${this.generateId()}`,
        title: input.title,
        reason: input.reason,
        scopeType: input.scope_type,
        scopeIds: input.scope_ids,
        startsAtUtc: new Date(input.starts_at_utc),
        endsAtUtc: new Date(input.ends_at_utc),
        createdBy: actor.id,
        now: currentNow,
      });

      const saved = await this.store.saveChangeFreeze(freeze, context);
      const serialized = serializeChangeFreeze(saved);

      const audit: AuditFactV2 = {
        event_id: this.generateId(),
        event_type: AUDIT_FACT_EVENT_TYPE,
        event_version: AUDIT_FACT_EVENT_VERSION_V2,
        producer: 'scheduling',
        occurred_at: currentNow.toISOString(),
        resource: {
          type: 'scheduling.change_freeze',
          id: saved.freezeId,
          sequence: saved.auditSequence,
        },
        payload: {
          actor: { type: actor.type, id: actor.id },
          action: 'SCHEDULING_CHANGE_FREEZE_CREATED',
          changes: [{ field: 'status', after: saved.status }],
        },
        context: actor.context ?? {},
      };
      await this.outbox.append(audit, context);

      if (idempotencyKey) {
        await this.store.saveIdempotency(
          {
            key: idempotencyKey,
            operation: 'freeze.create',
            payloadHash,
            responsePayload: serialized,
          },
          context,
        );
      }

      return serialized;
    });
  }

  async cancel(
    freezeId: string,
    reason: string,
    actor: SchedulingActor,
    idempotencyKey?: string,
  ) {
    const payloadHash = createHash('sha256')
      .update(JSON.stringify({ freezeId, reason }))
      .digest('hex');

    if (idempotencyKey) {
      const cached = await this.store.findIdempotency(
        idempotencyKey,
        'freeze.cancel',
      );
      if (cached) {
        if (cached.payloadHash !== payloadHash) {
          throw new SchedulingIdempotencyConflictError(idempotencyKey);
        }
        return cached.responsePayload;
      }
    }

    return this.unitOfWork.run(async (context) => {
      const existing = await this.store.findChangeFreezeById(freezeId, context);
      if (!existing) {
        throw new SchedulingNotFoundError('ChangeFreeze', freezeId);
      }
      const currentNow = this.now();
      const updated = cancelChangeFreeze(
        existing,
        actor.id,
        reason,
        currentNow,
      );
      const saved = await this.store.saveChangeFreeze(updated, context);
      const serialized = serializeChangeFreeze(saved);

      const audit: AuditFactV2 = {
        event_id: this.generateId(),
        event_type: AUDIT_FACT_EVENT_TYPE,
        event_version: AUDIT_FACT_EVENT_VERSION_V2,
        producer: 'scheduling',
        occurred_at: currentNow.toISOString(),
        resource: {
          type: 'scheduling.change_freeze',
          id: saved.freezeId,
          sequence: saved.auditSequence,
        },
        payload: {
          actor: { type: actor.type, id: actor.id },
          action: 'SCHEDULING_CHANGE_FREEZE_CANCELLED',
          changes: [
            { field: 'status', before: existing.status, after: saved.status },
            { field: 'cancel_reason', after: reason },
          ],
        },
        context: actor.context ?? {},
      };
      await this.outbox.append(audit, context);

      if (idempotencyKey) {
        await this.store.saveIdempotency(
          {
            key: idempotencyKey,
            operation: 'freeze.cancel',
            payloadHash,
            responsePayload: serialized,
          },
          context,
        );
      }

      return serialized;
    });
  }
}

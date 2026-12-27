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
  DEFAULT_SCHEDULING_POLICY_ID,
  createDefaultSchedulingPolicy,
  updateSchedulingPolicy,
} from '../domain/scheduling-policy';
import { SchedulingIdempotencyConflictError } from '../domain/scheduling.errors';
import type {
  PreferredHourWindow,
  ProactiveScanMode,
} from '../domain/scheduling.types';
import { serializeSchedulingPolicy } from './scheduling-serializer';
import type { SchedulingStorePort } from './scheduling-store.port';
import {
  SCHEDULING_CLOCK,
  SCHEDULING_DC_TIMEZONE_TOKEN,
  SCHEDULING_ID_GENERATOR,
  SCHEDULING_STORE,
  type SchedulingActor,
} from './scheduling.tokens';

@Injectable()
export class SchedulingPolicyUseCases {
  constructor(
    @Inject(SCHEDULING_STORE) private readonly store: SchedulingStorePort,
    @Inject(UNIT_OF_WORK_PORT) private readonly unitOfWork: UnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT) private readonly outbox: OutboxWriterPort,
    @Inject(SCHEDULING_DC_TIMEZONE_TOKEN)
    private readonly dcTimezone: string = 'Asia/Ho_Chi_Minh',
    @Inject(SCHEDULING_CLOCK)
    private readonly now: () => Date = () => new Date(),
    @Inject(SCHEDULING_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
  ) {}

  async getPolicy() {
    const existing = await this.store.findPolicy(DEFAULT_SCHEDULING_POLICY_ID);
    const policy =
      existing ?? createDefaultSchedulingPolicy(this.dcTimezone, this.now());
    return serializeSchedulingPolicy({
      ...policy,
      timezone: this.dcTimezone,
    });
  }

  async updatePolicy(
    input: {
      readonly preferred_hours: readonly {
        readonly day_of_week: number;
        readonly start_hhmm: string;
        readonly end_hhmm: string;
      }[];
      readonly max_concurrent_windows_per_rack: number;
      readonly default_lead_time_minutes: number;
      readonly proactive_scan_mode: ProactiveScanMode;
      readonly proactive_scan_cron?: string | null;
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
        'policy.update',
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
          'policy.update',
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
      const existing = await this.store.findPolicy(
        DEFAULT_SCHEDULING_POLICY_ID,
        context,
      );
      const base =
        existing ?? createDefaultSchedulingPolicy(this.dcTimezone, currentNow);

      const preferredHours: PreferredHourWindow[] = input.preferred_hours.map(
        (h) => ({
          dayOfWeek: h.day_of_week,
          startHhmm: h.start_hhmm,
          endHhmm: h.end_hhmm,
        }),
      );

      const updated = updateSchedulingPolicy(
        { ...base, timezone: this.dcTimezone },
        {
          preferredHours,
          maxConcurrentWindowsPerRack: input.max_concurrent_windows_per_rack,
          defaultLeadTimeMinutes: input.default_lead_time_minutes,
          proactiveScanMode: input.proactive_scan_mode,
          proactiveScanCron: input.proactive_scan_cron ?? null,
        },
        actor.id,
        currentNow,
      );

      const saved = await this.store.savePolicy(updated, context);
      const serialized = serializeSchedulingPolicy(saved);

      const audit: AuditFactV2 = {
        event_id: this.generateId(),
        event_type: AUDIT_FACT_EVENT_TYPE,
        event_version: AUDIT_FACT_EVENT_VERSION_V2,
        producer: 'scheduling',
        occurred_at: currentNow.toISOString(),
        resource: {
          type: 'scheduling.policy',
          id: saved.policyId,
          sequence: saved.auditSequence,
        },
        payload: {
          actor: { type: actor.type, id: actor.id },
          action: 'SCHEDULING_POLICY_UPDATED',
          changes: [
            {
              field: 'proactive_scan_mode',
              before: base.proactiveScanMode,
              after: saved.proactiveScanMode,
            },
            {
              field: 'max_concurrent_windows_per_rack',
              before: base.maxConcurrentWindowsPerRack,
              after: saved.maxConcurrentWindowsPerRack,
            },
          ],
        },
        context: actor.context ?? {},
      };
      await this.outbox.append(audit, context);

      if (idempotencyKey) {
        await this.store.saveIdempotency(
          {
            key: idempotencyKey,
            operation: 'policy.update',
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

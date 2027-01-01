import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  ASSET_GRAPH_QUERIES_PORT,
  type AssetGraphQueriesPort,
} from '@modules/asset-topology';
import {
  MONITORING_WINDOW_RECONCILIATION_PORT,
  type MonitoringWindowReconciliationPort,
} from '@modules/monitoring';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
  OUTBOX_WRITER_PORT,
  UNIT_OF_WORK_PORT,
  type AuditFactChangeV2,
  type AuditFactV2,
  type OutboxWriterPort,
  type UnitOfWorkPort,
} from '@platform/events';
import {
  REALTIME_EVENT_PUBLISHER_PORT,
  type PlatformRealtimePublisherPort,
} from '@platform/realtime';
import {
  SCHEDULING_EVENT_VERSION,
  SCHEDULING_WINDOW_COMPLETED_EVENT_TYPE,
  SCHEDULING_WINDOW_CREATED_EVENT_TYPE,
  type SchedulingWindowCompletedFact,
  type SchedulingWindowCreatedFact,
} from '../contracts';
import { evaluateWindowGuardrails } from '../domain/conflict-evaluator';
import {
  activateMaintenanceWindow,
  cancelMaintenanceWindow,
  completeMaintenanceWindow,
  createMaintenanceWindowRecord,
  extendMaintenanceWindow,
  recordWindowReconciliation,
} from '../domain/maintenance-window';
import {
  DEFAULT_SCHEDULING_POLICY_ID,
  createDefaultSchedulingPolicy,
} from '../domain/scheduling-policy';
import {
  SchedulingGuardrailBlockedError,
  SchedulingIdempotencyConflictError,
  SchedulingNotFoundError,
  SchedulingOverrideForbiddenError,
} from '../domain/scheduling.errors';
import type {
  GuardrailDecision,
  GuardrailOverrideInput,
  MaintenanceWindowSource,
  MaintenanceWindowStatus,
  SchedulingScopeType,
} from '../domain/scheduling.types';
import {
  serializeGuardrailFinding,
  serializeMaintenanceWindow,
} from './scheduling-serializer';
import type { SchedulingStorePort } from './scheduling-store.port';
import type { SchedulingWorkflowSignalPort } from './scheduling-workflow-signal.port';
import {
  SCHEDULING_CLOCK,
  SCHEDULING_DC_TIMEZONE_TOKEN,
  SCHEDULING_ID_GENERATOR,
  SCHEDULING_STORE,
  SCHEDULING_WORKFLOW_SIGNAL_PORT,
  type SchedulingActor,
} from './scheduling.tokens';

export interface CreateWindowCommand {
  readonly title: string;
  readonly reason: string;
  readonly scope_type: SchedulingScopeType;
  readonly scope_ids: readonly string[];
  readonly starts_at_utc: string;
  readonly ends_at_utc: string;
  readonly ticket_id?: number | null;
  readonly incident_id?: string | null;
  readonly override?: GuardrailOverrideInput | null;
  readonly source?: MaintenanceWindowSource;
  readonly source_ref_id?: string | null;
}

@Injectable()
export class MaintenanceWindowUseCases {
  private readonly logger = new Logger(MaintenanceWindowUseCases.name);

  constructor(
    @Inject(SCHEDULING_STORE) private readonly store: SchedulingStorePort,
    @Inject(ASSET_GRAPH_QUERIES_PORT)
    private readonly assetGraph: AssetGraphQueriesPort,
    @Inject(MONITORING_WINDOW_RECONCILIATION_PORT)
    private readonly reconciliation: MonitoringWindowReconciliationPort,
    @Inject(UNIT_OF_WORK_PORT) private readonly unitOfWork: UnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT) private readonly outbox: OutboxWriterPort,
    @Inject(SCHEDULING_DC_TIMEZONE_TOKEN)
    private readonly dcTimezone: string = 'Asia/Ho_Chi_Minh',
    @Inject(SCHEDULING_CLOCK)
    private readonly now: () => Date = () => new Date(),
    @Inject(SCHEDULING_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
    @Optional()
    @Inject(SCHEDULING_WORKFLOW_SIGNAL_PORT)
    private readonly workflowSignal?: SchedulingWorkflowSignalPort,
    @Optional()
    @Inject(REALTIME_EVENT_PUBLISHER_PORT)
    private readonly realtime?: PlatformRealtimePublisherPort,
  ) {}

  async getById(windowId: string) {
    const found = await this.store.findWindowById(windowId);
    if (!found) {
      throw new SchedulingNotFoundError('MaintenanceWindow', windowId);
    }
    return serializeMaintenanceWindow(found);
  }

  async list(filter: {
    readonly afterWindowId?: string;
    readonly pageSize: number;
    readonly siteId?: string;
    readonly roomId?: string;
    readonly rackId?: string;
    readonly assetId?: string;
    readonly status?: MaintenanceWindowStatus;
    readonly fromUtc?: Date;
    readonly toUtc?: Date;
  }) {
    const page = await this.store.listWindows(filter);
    return {
      items: page.items.map(serializeMaintenanceWindow),
      nextCursor: page.nextCursor,
    };
  }

  async preview(input: {
    readonly scope_type: SchedulingScopeType;
    readonly scope_ids: readonly string[];
    readonly starts_at_utc: string;
    readonly ends_at_utc: string;
    readonly exclude_window_id?: string | null;
  }) {
    const evaluation = await this.evaluateInterval({
      scopeType: input.scope_type,
      scopeIds: input.scope_ids,
      startsAtUtc: new Date(input.starts_at_utc),
      endsAtUtc: new Date(input.ends_at_utc),
      excludeWindowId: input.exclude_window_id ?? undefined,
    });

    return {
      guardrail_decision: evaluation.guardrailDecision,
      resolved_asset_refs: [...evaluation.resolvedAssetRefs],
      hard_blocks: evaluation.hardBlocks.map(serializeGuardrailFinding),
      soft_warnings: evaluation.softWarnings.map(serializeGuardrailFinding),
    };
  }

  async create(
    input: CreateWindowCommand,
    actor: SchedulingActor,
    idempotencyKey?: string,
  ) {
    const payloadHash = createHash('sha256')
      .update(JSON.stringify(input))
      .digest('hex');

    if (idempotencyKey) {
      const cached = await this.store.findIdempotency(
        idempotencyKey,
        'window.create',
      );
      if (cached) {
        if (cached.payloadHash !== payloadHash) {
          throw new SchedulingIdempotencyConflictError(idempotencyKey);
        }
        return cached.responsePayload;
      }
    }

    const startsAtUtc = new Date(input.starts_at_utc);
    const endsAtUtc = new Date(input.ends_at_utc);
    const evaluation = await this.evaluateInterval({
      scopeType: input.scope_type,
      scopeIds: input.scope_ids,
      startsAtUtc,
      endsAtUtc,
    });

    const { decision, overrideReason } = this.enforceGuardrails(
      evaluation.hardBlocks,
      evaluation.guardrailDecision,
      input.override ?? null,
      actor,
    );

    const saved = await this.unitOfWork.run(async (context) => {
      if (idempotencyKey) {
        const cachedInTx = await this.store.findIdempotency(
          idempotencyKey,
          'window.create',
          context,
        );
        if (cachedInTx) {
          if (cachedInTx.payloadHash !== payloadHash) {
            throw new SchedulingIdempotencyConflictError(idempotencyKey);
          }
          return null;
        }
      }

      const currentNow = this.now();
      const record = createMaintenanceWindowRecord({
        windowId: `win-${this.generateId()}`,
        title: input.title,
        reason: input.reason,
        scopeType: input.scope_type,
        scopeIds: input.scope_ids,
        resolvedAssetRefs: evaluation.resolvedAssetRefs,
        startsAtUtc,
        endsAtUtc,
        source: input.source ?? 'MANUAL',
        sourceRefId: input.source_ref_id ?? null,
        ticketId: input.ticket_id ?? null,
        incidentId: input.incident_id ?? null,
        guardrailDecision: decision,
        overrideReason,
        createdBy: actor.id,
        now: currentNow,
      });

      const persisted = await this.store.saveWindow(record, context);
      const serialized = serializeMaintenanceWindow(persisted);

      const createdFact: SchedulingWindowCreatedFact = {
        event_id: this.generateId(),
        event_type: SCHEDULING_WINDOW_CREATED_EVENT_TYPE,
        event_version: SCHEDULING_EVENT_VERSION,
        producer: 'scheduling',
        occurred_at: currentNow.toISOString(),
        resource: {
          type: 'scheduling.maintenance_window',
          id: persisted.windowId,
          sequence: persisted.auditSequence,
        },
        payload: {
          window_id: persisted.windowId,
          status: persisted.status,
          starts_at_utc: persisted.startsAtUtc.toISOString(),
          ends_at_utc: persisted.endsAtUtc.toISOString(),
          actor_id: actor.id,
        },
        context: actor.context ?? {},
      };
      await this.outbox.append(createdFact, context);

      await this.appendAudit(
        persisted.windowId,
        persisted.auditSequence,
        actor,
        decision === 'HARD_BLOCK_OVERRIDDEN'
          ? 'SCHEDULING_HARD_BLOCK_OVERRIDDEN'
          : 'SCHEDULING_WINDOW_CREATED',
        [
          { field: 'status', after: persisted.status },
          { field: 'guardrail_decision', after: persisted.guardrailDecision },
          ...(overrideReason
            ? [{ field: 'override_reason', after: overrideReason }]
            : []),
        ],
        currentNow,
        context,
      );

      if (idempotencyKey) {
        await this.store.saveIdempotency(
          {
            key: idempotencyKey,
            operation: 'window.create',
            payloadHash,
            responsePayload: serialized,
          },
          context,
        );
      }

      return persisted;
    });

    if (!saved) {
      const replay = await this.store.findIdempotency(
        idempotencyKey!,
        'window.create',
      );
      return replay!.responsePayload;
    }

    await this.bestEffortSignal(() =>
      this.workflowSignal?.submitWindow({
        windowId: saved.windowId,
        startsAtUtc: saved.startsAtUtc.toISOString(),
        endsAtUtc: saved.endsAtUtc.toISOString(),
      }),
    );

    const result = serializeMaintenanceWindow(saved);
    await this.emitRealtime('scheduling.window.created', result);
    return result;
  }

  async activate(windowId: string): Promise<void> {
    const activated = await this.unitOfWork.run(async (context) => {
      const existing = await this.store.findWindowById(windowId, context);
      if (!existing || existing.status !== 'SCHEDULED') {
        return null;
      }
      const currentNow = this.now();
      const updated = activateMaintenanceWindow(existing, currentNow);
      const saved = await this.store.saveWindow(updated, context);
      await this.appendAudit(
        saved.windowId,
        saved.auditSequence,
        { type: 'system', id: 'scheduling:window-workflow' },
        'SCHEDULING_WINDOW_ACTIVATED',
        [{ field: 'status', before: existing.status, after: saved.status }],
        currentNow,
        context,
      );
      return saved;
    });
    if (activated) {
      await this.emitRealtime(
        'scheduling.window.activated',
        serializeMaintenanceWindow(activated),
      );
    }
  }

  async extend(
    windowId: string,
    input: {
      readonly new_ends_at_utc: string;
      readonly reason: string;
      readonly override?: GuardrailOverrideInput | null;
    },
    actor: SchedulingActor,
    idempotencyKey?: string,
  ) {
    const payloadHash = createHash('sha256')
      .update(JSON.stringify({ windowId, ...input }))
      .digest('hex');

    if (idempotencyKey) {
      const cached = await this.store.findIdempotency(
        idempotencyKey,
        'window.extend',
      );
      if (cached) {
        if (cached.payloadHash !== payloadHash) {
          throw new SchedulingIdempotencyConflictError(idempotencyKey);
        }
        return cached.responsePayload;
      }
    }

    const existing = await this.store.findWindowById(windowId);
    if (!existing) {
      throw new SchedulingNotFoundError('MaintenanceWindow', windowId);
    }

    const newEndsAtUtc = new Date(input.new_ends_at_utc);
    const evaluation = await this.evaluateInterval({
      scopeType: existing.scopeType,
      scopeIds: existing.scopeIds,
      startsAtUtc: existing.startsAtUtc,
      endsAtUtc: newEndsAtUtc,
      excludeWindowId: existing.windowId,
    });

    const { decision, overrideReason } = this.enforceGuardrails(
      evaluation.hardBlocks,
      evaluation.guardrailDecision,
      input.override ?? null,
      actor,
    );

    const saved = await this.unitOfWork.run(async (context) => {
      const current = await this.store.findWindowById(windowId, context);
      if (!current) {
        throw new SchedulingNotFoundError('MaintenanceWindow', windowId);
      }
      const currentNow = this.now();
      const updated = extendMaintenanceWindow(
        current,
        newEndsAtUtc,
        decision,
        overrideReason,
        currentNow,
      );
      const persisted = await this.store.saveWindow(updated, context);
      const serialized = serializeMaintenanceWindow(persisted);

      await this.appendAudit(
        persisted.windowId,
        persisted.auditSequence,
        actor,
        'SCHEDULING_WINDOW_EXTENDED',
        [
          {
            field: 'ends_at_utc',
            before: current.endsAtUtc.toISOString(),
            after: persisted.endsAtUtc.toISOString(),
          },
          { field: 'reason', after: input.reason },
        ],
        currentNow,
        context,
      );

      if (idempotencyKey) {
        await this.store.saveIdempotency(
          {
            key: idempotencyKey,
            operation: 'window.extend',
            payloadHash,
            responsePayload: serialized,
          },
          context,
        );
      }

      return persisted;
    });

    await this.bestEffortSignal(() =>
      this.workflowSignal?.signalWindow({
        windowId: saved.windowId,
        signal: 'extend',
        newEndsAtUtc: saved.endsAtUtc.toISOString(),
      }),
    );

    const result = serializeMaintenanceWindow(saved);
    await this.emitRealtime('scheduling.window.extended', result);
    return result;
  }

  async endEarly(
    windowId: string,
    reason: string,
    actor: SchedulingActor,
    idempotencyKey?: string,
  ) {
    return this.closeAndReconcile(
      windowId,
      'COMPLETED',
      reason,
      actor,
      idempotencyKey,
      'window.end_early',
      true,
    );
  }

  async completeFromTimer(windowId: string) {
    return this.closeAndReconcile(
      windowId,
      'COMPLETED',
      'Scheduled window ends_at_utc reached',
      { type: 'system', id: 'scheduling:window-workflow' },
      undefined,
      'window.complete',
      false,
    );
  }

  async cancel(
    windowId: string,
    reason: string,
    actor: SchedulingActor,
    idempotencyKey?: string,
  ) {
    return this.closeAndReconcile(
      windowId,
      'CANCELLED',
      reason,
      actor,
      idempotencyKey,
      'window.cancel',
      true,
    );
  }

  private async closeAndReconcile(
    windowId: string,
    targetStatus: 'COMPLETED' | 'CANCELLED',
    reason: string,
    actor: SchedulingActor,
    idempotencyKey: string | undefined,
    operation: string,
    signalWorkflow: boolean,
  ) {
    const payloadHash = createHash('sha256')
      .update(JSON.stringify({ windowId, targetStatus, reason }))
      .digest('hex');

    if (idempotencyKey) {
      const cached = await this.store.findIdempotency(
        idempotencyKey,
        operation,
      );
      if (cached) {
        if (cached.payloadHash !== payloadHash) {
          throw new SchedulingIdempotencyConflictError(idempotencyKey);
        }
        return cached.responsePayload;
      }
    }

    const closed = await this.unitOfWork.run(async (context) => {
      const existing = await this.store.findWindowById(windowId, context);
      if (!existing) {
        throw new SchedulingNotFoundError('MaintenanceWindow', windowId);
      }
      const wasActive = existing.status === 'ACTIVE';
      const currentNow = this.now();
      const updated =
        targetStatus === 'COMPLETED'
          ? completeMaintenanceWindow(existing, currentNow)
          : cancelMaintenanceWindow(existing, currentNow);
      const saved = await this.store.saveWindow(updated, context);

      const fact: SchedulingWindowCompletedFact = {
        event_id: this.generateId(),
        event_type: SCHEDULING_WINDOW_COMPLETED_EVENT_TYPE,
        event_version: SCHEDULING_EVENT_VERSION,
        producer: 'scheduling',
        occurred_at: currentNow.toISOString(),
        resource: {
          type: 'scheduling.maintenance_window',
          id: saved.windowId,
          sequence: saved.auditSequence,
        },
        payload: {
          window_id: saved.windowId,
          status: saved.status,
          starts_at_utc: saved.startsAtUtc.toISOString(),
          ends_at_utc: saved.endsAtUtc.toISOString(),
          actor_id: actor.id,
        },
        context: actor.context ?? {},
      };
      await this.outbox.append(fact, context);

      await this.appendAudit(
        saved.windowId,
        saved.auditSequence,
        actor,
        targetStatus === 'COMPLETED'
          ? 'SCHEDULING_WINDOW_COMPLETED'
          : 'SCHEDULING_WINDOW_CANCELLED',
        [
          { field: 'status', before: existing.status, after: saved.status },
          { field: 'reason', after: reason },
        ],
        currentNow,
        context,
      );

      return { saved, wasActive };
    });

    if (signalWorkflow) {
      await this.bestEffortSignal(() =>
        this.workflowSignal?.signalWindow({
          windowId: closed.saved.windowId,
          signal: targetStatus === 'COMPLETED' ? 'end_early' : 'cancel',
        }),
      );
    }

    let finalWindow = closed.saved;
    if (targetStatus === 'COMPLETED' || closed.wasActive) {
      const reconciledAtUtc = this.now();
      const recon = await this.reconciliation.reconcileClosedWindow({
        windowId: finalWindow.windowId,
        reconciledAtUtc,
        requestContext: actor.context,
      });

      finalWindow = await this.unitOfWork.run(async (context) => {
        const latest = await this.store.findWindowById(
          finalWindow.windowId,
          context,
        );
        if (!latest) return finalWindow;
        const updated = recordWindowReconciliation(
          latest,
          recon.evaluated_count,
          reconciledAtUtc,
        );
        const persisted = await this.store.saveWindow(updated, context);

        await this.appendAudit(
          persisted.windowId,
          persisted.auditSequence,
          { type: 'system', id: 'scheduling:reconciler' },
          'SCHEDULING_WINDOW_RECONCILED',
          [
            { field: 'evaluated_count', after: recon.evaluated_count },
            { field: 'correlated_count', after: recon.correlated_count },
          ],
          reconciledAtUtc,
          context,
        );

        if (idempotencyKey) {
          await this.store.saveIdempotency(
            {
              key: idempotencyKey,
              operation,
              payloadHash,
              responsePayload: serializeMaintenanceWindow(persisted),
            },
            context,
          );
        }

        return persisted;
      });
    } else if (idempotencyKey) {
      await this.unitOfWork.run(async (context) => {
        await this.store.saveIdempotency(
          {
            key: idempotencyKey,
            operation,
            payloadHash,
            responsePayload: serializeMaintenanceWindow(finalWindow),
          },
          context,
        );
      });
    }

    const result = serializeMaintenanceWindow(finalWindow);
    await this.emitRealtime(
      targetStatus === 'COMPLETED'
        ? 'scheduling.window.completed'
        : 'scheduling.window.cancelled',
      result,
    );
    return result;
  }

  private async emitRealtime(
    type: string,
    window: ReturnType<typeof serializeMaintenanceWindow>,
  ): Promise<void> {
    if (!this.realtime) {
      return;
    }
    try {
      await this.realtime.publish({
        event_id: this.generateId(),
        topic: 'maintenance',
        type,
        occurred_at: this.now().toISOString(),
        entity_id: window.window_id,
        payload: {
          window_id: window.window_id,
          status: window.status,
          scope_type: window.scope_type,
          scope_ids: window.scope_ids,
          starts_at_utc: window.starts_at_utc,
          ends_at_utc: window.ends_at_utc,
          suppressed_alert_count: window.suppressed_alert_count,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Realtime publish failed for ${type} on ${window.window_id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async evaluateInterval(input: {
    readonly scopeType: SchedulingScopeType;
    readonly scopeIds: readonly string[];
    readonly startsAtUtc: Date;
    readonly endsAtUtc: Date;
    readonly excludeWindowId?: string;
  }) {
    const [graphSnapshot, activeFreezes, overlappingWindows, policyDoc] =
      await Promise.all([
        this.assetGraph.getSnapshot(),
        this.store.findOverlappingActiveFreezes(
          input.startsAtUtc,
          input.endsAtUtc,
        ),
        this.store.findOverlappingWindows(input.startsAtUtc, input.endsAtUtc),
        this.store.findPolicy(DEFAULT_SCHEDULING_POLICY_ID),
      ]);

    const policy =
      policyDoc ?? createDefaultSchedulingPolicy(this.dcTimezone, this.now());

    return evaluateWindowGuardrails({
      scopeType: input.scopeType,
      scopeIds: input.scopeIds,
      startsAtUtc: input.startsAtUtc,
      endsAtUtc: input.endsAtUtc,
      excludeWindowId: input.excludeWindowId,
      graphSnapshot,
      activeFreezes,
      overlappingWindows,
      preferredHours: policy.preferredHours,
      maxConcurrentWindowsPerRack: policy.maxConcurrentWindowsPerRack,
      dcTimezone: this.dcTimezone,
    });
  }

  private enforceGuardrails(
    hardBlocks: readonly ReturnType<
      typeof evaluateWindowGuardrails
    >['hardBlocks'][number][],
    baseDecision: GuardrailDecision,
    override: GuardrailOverrideInput | null,
    actor: SchedulingActor,
  ): {
    readonly decision: GuardrailDecision;
    readonly overrideReason: string | null;
  } {
    if (hardBlocks.length === 0) {
      return { decision: baseDecision, overrideReason: null };
    }

    if (!override || override.acknowledgement !== 'OVERRIDE') {
      throw new SchedulingGuardrailBlockedError(
        hardBlocks[0].message,
        'REQUIRES_OVERRIDE_PERMISSION',
        hardBlocks,
      );
    }

    const perms = actor.permissions ?? [];
    if (!perms.includes('scheduling:override')) {
      throw new SchedulingOverrideForbiddenError();
    }

    return {
      decision: 'HARD_BLOCK_OVERRIDDEN',
      overrideReason: override.reason,
    };
  }

  private async appendAudit(
    windowId: string,
    sequence: number,
    actor: SchedulingActor,
    action: string,
    changes: readonly AuditFactChangeV2[],
    occurredAt: Date,
    context: Parameters<OutboxWriterPort['append']>[1],
  ): Promise<void> {
    const audit: AuditFactV2 = {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: 'scheduling',
      occurred_at: occurredAt.toISOString(),
      resource: {
        type: 'scheduling.maintenance_window',
        id: windowId,
        sequence,
      },
      payload: {
        actor: { type: actor.type, id: actor.id },
        action,
        changes: [...changes],
      },
      context: actor.context ?? {},
    };
    await this.outbox.append(audit, context);
  }

  private async bestEffortSignal(
    fn: () => Promise<void> | undefined,
  ): Promise<void> {
    try {
      await fn();
    } catch (error) {
      this.logger.warn(
        `Best-effort workflow signal failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

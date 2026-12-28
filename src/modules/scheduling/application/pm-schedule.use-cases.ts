import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  ASSET_GRAPH_QUERIES_PORT,
  type AssetGraphQueriesPort,
} from '@modules/asset-topology';
import {
  MAINTENANCE_ACTIVITY_COMMANDS_PORT,
  type MaintenanceActivityCommandsPort,
} from '@modules/maintenance';
import { TICKET_COMMANDS_PORT, type TicketCommandsPort } from '@modules/ticket';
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
  SCHEDULING_EVENT_VERSION,
  SCHEDULING_PM_OCCURRENCE_MATERIALIZED_EVENT_TYPE,
  type SchedulingPmMaterializedFact,
} from '../contracts';
import {
  evaluateWindowGuardrails,
  expandScopeToAssetRefs,
} from '../domain/conflict-evaluator';
import type { PmOccurrenceRecord } from '../domain/pm-occurrence';
import {
  createPmScheduleRecord,
  type PmScheduleRecord,
} from '../domain/pm-schedule';
import {
  computeNextOccurrenceUtc,
  parseRrule,
} from '../domain/rrule-calculator';
import {
  DEFAULT_SCHEDULING_POLICY_ID,
  createDefaultSchedulingPolicy,
} from '../domain/scheduling-policy';
import {
  SchedulingDependencyUnavailableError,
  SchedulingIdempotencyConflictError,
  SchedulingNotFoundError,
} from '../domain/scheduling.errors';
import type {
  AssetLockPolicy,
  PmOccurrenceStatus,
  PmOverlapPolicy,
  PmScheduleStatus,
  SchedulingScopeType,
  WindowPolicy,
} from '../domain/scheduling.types';
import { MaintenanceWindowUseCases } from './maintenance-window.use-cases';
import { ScheduleProposalUseCases } from './schedule-proposal.use-cases';
import {
  serializePmOccurrence,
  serializePmSchedule,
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

@Injectable()
export class PmScheduleUseCases {
  private readonly logger = new Logger(PmScheduleUseCases.name);

  constructor(
    @Inject(SCHEDULING_STORE) private readonly store: SchedulingStorePort,
    @Inject(ASSET_GRAPH_QUERIES_PORT)
    private readonly assetGraph: AssetGraphQueriesPort,
    @Inject(MAINTENANCE_ACTIVITY_COMMANDS_PORT)
    private readonly maintenanceCommands: MaintenanceActivityCommandsPort,
    private readonly windows: MaintenanceWindowUseCases,
    private readonly proposals: ScheduleProposalUseCases,
    @Inject(UNIT_OF_WORK_PORT) private readonly unitOfWork: UnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT) private readonly outbox: OutboxWriterPort,
    @Inject(SCHEDULING_DC_TIMEZONE_TOKEN)
    private readonly dcTimezone: string = 'Asia/Ho_Chi_Minh',
    @Inject(SCHEDULING_CLOCK)
    private readonly now: () => Date = () => new Date(),
    @Inject(SCHEDULING_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
    @Optional()
    @Inject(TICKET_COMMANDS_PORT)
    private readonly ticketCommands?: TicketCommandsPort,
    @Optional()
    @Inject(SCHEDULING_WORKFLOW_SIGNAL_PORT)
    private readonly workflowSignal?: SchedulingWorkflowSignalPort,
  ) {}

  async getById(scheduleId: string) {
    const found = await this.store.findPmScheduleById(scheduleId);
    if (!found) {
      throw new SchedulingNotFoundError('PmSchedule', scheduleId);
    }
    return serializePmSchedule(found);
  }

  async getNextWakeupAtUtc(scheduleId: string): Promise<string | null> {
    const schedule = await this.store.findPmScheduleById(scheduleId);
    if (!schedule || schedule.status !== 'ACTIVE' || !schedule.nextRunAtUtc) {
      return null;
    }
    const wakeupMs = Math.max(
      this.now().getTime(),
      schedule.nextRunAtUtc.getTime() - schedule.leadTimeMinutes * 60_000,
    );
    return new Date(wakeupMs).toISOString();
  }

  async list(filter: {
    readonly afterScheduleId?: string;
    readonly pageSize: number;
    readonly status?: PmScheduleStatus;
  }) {
    const page = await this.store.listPmSchedules(filter);
    return {
      items: page.items.map(serializePmSchedule),
      nextCursor: page.nextCursor,
    };
  }

  async listOccurrences(filter: {
    readonly scheduleId: string;
    readonly afterOccurrenceId?: string;
    readonly pageSize: number;
    readonly status?: PmOccurrenceStatus;
  }) {
    const schedule = await this.store.findPmScheduleById(filter.scheduleId);
    if (!schedule) {
      throw new SchedulingNotFoundError('PmSchedule', filter.scheduleId);
    }
    const page = await this.store.listOccurrences(filter);
    return {
      items: page.items.map(serializePmOccurrence),
      nextCursor: page.nextCursor,
    };
  }

  async create(
    input: {
      readonly title: string;
      readonly description?: string | null;
      readonly scope_type: SchedulingScopeType;
      readonly scope_ids: readonly string[];
      readonly rrule: string;
      readonly lead_time_minutes: number;
      readonly duration_minutes: number;
      readonly overlap_policy: PmOverlapPolicy;
      readonly window_policy: WindowPolicy;
      readonly asset_lock_policy: AssetLockPolicy;
      readonly checklist_template?: readonly {
        readonly step_id?: string | null;
        readonly title: string;
        readonly runbook_ref?: string | null;
      }[];
      readonly default_business_owner_user_id: string;
      readonly default_assignee_user_id: string;
      readonly assignee_role?: string | null;
      readonly priority_id: number;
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
        'pm.create',
      );
      if (cached) {
        if (cached.payloadHash !== payloadHash) {
          throw new SchedulingIdempotencyConflictError(idempotencyKey);
        }
        return cached.responsePayload;
      }
    }

    const parsedRrule = parseRrule(input.rrule);
    const currentNow = this.now();
    const nextRunAtUtc = computeNextOccurrenceUtc({
      rrule: parsedRrule,
      afterUtc: currentNow,
      anchorUtc: currentNow,
      dcTimezone: this.dcTimezone,
    });

    const saved = await this.unitOfWork.run(async (context) => {
      const record = createPmScheduleRecord({
        scheduleId: `pms-${this.generateId()}`,
        title: input.title,
        description: input.description ?? null,
        scopeType: input.scope_type,
        scopeIds: input.scope_ids,
        rrule: input.rrule,
        leadTimeMinutes: input.lead_time_minutes,
        durationMinutes: input.duration_minutes,
        overlapPolicy: input.overlap_policy,
        windowPolicy: input.window_policy,
        assetLockPolicy: input.asset_lock_policy,
        checklistTemplate: (input.checklist_template ?? []).map((item) => ({
          stepId: item.step_id ?? null,
          title: item.title,
          runbookRef: item.runbook_ref ?? null,
        })),
        defaultBusinessOwnerUserId: input.default_business_owner_user_id,
        defaultAssigneeUserId: input.default_assignee_user_id,
        assigneeRole: input.assignee_role ?? null,
        priorityId: input.priority_id,
        nextRunAtUtc,
        createdBy: actor.id,
        now: currentNow,
      });

      const persisted = await this.store.savePmSchedule(record, context);
      const serialized = serializePmSchedule(persisted);

      await this.appendAudit(
        'scheduling.pm_schedule',
        persisted.scheduleId,
        persisted.auditSequence,
        actor,
        'SCHEDULING_PM_SCHEDULE_CREATED',
        [{ field: 'status', after: persisted.status }],
        currentNow,
        context,
      );

      if (idempotencyKey) {
        await this.store.saveIdempotency(
          {
            key: idempotencyKey,
            operation: 'pm.create',
            payloadHash,
            responsePayload: serialized,
          },
          context,
        );
      }

      return persisted;
    });

    if (saved.nextRunAtUtc) {
      const wakeup = new Date(
        Math.max(
          currentNow.getTime(),
          saved.nextRunAtUtc.getTime() - saved.leadTimeMinutes * 60_000,
        ),
      );
      await this.bestEffortSignal(() =>
        this.workflowSignal?.submitPmSchedule({
          scheduleId: saved.scheduleId,
          nextWakeupAtUtc: wakeup.toISOString(),
        }),
      );
    }

    return serializePmSchedule(saved);
  }

  async update(
    scheduleId: string,
    input: {
      readonly title?: string;
      readonly description?: string | null;
      readonly rrule?: string;
      readonly lead_time_minutes?: number;
      readonly duration_minutes?: number;
      readonly overlap_policy?: PmOverlapPolicy;
      readonly window_policy?: WindowPolicy;
      readonly asset_lock_policy?: AssetLockPolicy;
      readonly status?: PmScheduleStatus;
    },
    actor: SchedulingActor,
    idempotencyKey?: string,
  ) {
    const payloadHash = createHash('sha256')
      .update(JSON.stringify({ scheduleId, ...input }))
      .digest('hex');

    if (idempotencyKey) {
      const cached = await this.store.findIdempotency(
        idempotencyKey,
        'pm.update',
      );
      if (cached) {
        if (cached.payloadHash !== payloadHash) {
          throw new SchedulingIdempotencyConflictError(idempotencyKey);
        }
        return cached.responsePayload;
      }
    }

    const saved = await this.unitOfWork.run(async (context) => {
      const existing = await this.store.findPmScheduleById(scheduleId, context);
      if (!existing) {
        throw new SchedulingNotFoundError('PmSchedule', scheduleId);
      }

      const currentNow = this.now();
      const nextRrule = input.rrule ?? existing.rrule;
      let nextRunAtUtc = existing.nextRunAtUtc;
      if (input.rrule || input.status === 'ACTIVE') {
        const parsed = parseRrule(nextRrule);
        nextRunAtUtc = computeNextOccurrenceUtc({
          rrule: parsed,
          afterUtc: currentNow,
          anchorUtc: existing.createdAtUtc,
          dcTimezone: this.dcTimezone,
        });
      }

      const updated: PmScheduleRecord = {
        ...existing,
        title: input.title ?? existing.title,
        description:
          input.description !== undefined
            ? input.description
            : existing.description,
        rrule: nextRrule,
        leadTimeMinutes: input.lead_time_minutes ?? existing.leadTimeMinutes,
        durationMinutes: input.duration_minutes ?? existing.durationMinutes,
        overlapPolicy: input.overlap_policy ?? existing.overlapPolicy,
        windowPolicy: input.window_policy ?? existing.windowPolicy,
        assetLockPolicy: input.asset_lock_policy ?? existing.assetLockPolicy,
        status: input.status ?? existing.status,
        nextRunAtUtc,
        updatedAtUtc: currentNow,
      };

      const persisted = await this.store.savePmSchedule(updated, context);
      const serialized = serializePmSchedule(persisted);

      await this.appendAudit(
        'scheduling.pm_schedule',
        persisted.scheduleId,
        persisted.auditSequence,
        actor,
        'SCHEDULING_PM_SCHEDULE_UPDATED',
        [{ field: 'status', before: existing.status, after: persisted.status }],
        currentNow,
        context,
      );

      if (idempotencyKey) {
        await this.store.saveIdempotency(
          {
            key: idempotencyKey,
            operation: 'pm.update',
            payloadHash,
            responsePayload: serialized,
          },
          context,
        );
      }

      return persisted;
    });

    if (saved.status === 'PAUSED') {
      await this.bestEffortSignal(() =>
        this.workflowSignal?.signalPmSchedule({
          scheduleId: saved.scheduleId,
          signal: 'pause',
        }),
      );
    } else if (saved.status === 'ARCHIVED') {
      await this.bestEffortSignal(() =>
        this.workflowSignal?.signalPmSchedule({
          scheduleId: saved.scheduleId,
          signal: 'archive',
        }),
      );
    } else {
      await this.bestEffortSignal(() =>
        this.workflowSignal?.signalPmSchedule({
          scheduleId: saved.scheduleId,
          signal: 'recompute',
        }),
      );
    }

    return serializePmSchedule(saved);
  }

  /**
   * Materializes the current `nextRunAtUtc` occurrence of a PM Schedule.
   * Returns the next wakeup timestamp (UTC ISO) for the Restate workflow, or null if stopped.
   */
  async materializeNextOccurrence(scheduleId: string): Promise<{
    readonly nextWakeupAtUtc: string | null;
    readonly occurrenceId: string | null;
  }> {
    const schedule = await this.store.findPmScheduleById(scheduleId);
    if (!schedule || schedule.status !== 'ACTIVE' || !schedule.nextRunAtUtc) {
      return { nextWakeupAtUtc: null, occurrenceId: null };
    }

    const currentNow = this.now();
    const startUtc = schedule.nextRunAtUtc;
    const endUtc = new Date(
      startUtc.getTime() + schedule.durationMinutes * 60_000,
    );
    const occurrenceKey = startUtc.toISOString();

    const existingOcc = await this.store.findOccurrenceByKey(
      schedule.scheduleId,
      occurrenceKey,
    );
    if (existingOcc) {
      return {
        nextWakeupAtUtc: this.computeNextWakeupIso(schedule, startUtc),
        occurrenceId: existingOcc.occurrenceId,
      };
    }

    // 0. If the scheduled window already ended (e.g. downtime), mark OVERDUE and advance cursor
    if (endUtc.getTime() <= currentNow.getTime()) {
      const missed = await this.unitOfWork.run(async (context) => {
        const overdue: PmOccurrenceRecord = {
          occurrenceId: `pmo-${this.generateId()}`,
          scheduleId: schedule.scheduleId,
          occurrenceKey,
          scheduledStartAtUtc: startUtc,
          scheduledEndAtUtc: endUtc,
          dueAtUtc: endUtc,
          status: 'OVERDUE',
          ticketId: null,
          activityId: null,
          windowId: null,
          proposalId: null,
          conflictFindings: [],
          updatedAtUtc: currentNow,
          auditSequence: 1,
        };
        const persisted = await this.store.saveOccurrence(overdue, context);
        await this.advanceScheduleNextRun(
          schedule,
          startUtc,
          currentNow,
          context,
        );
        await this.appendAudit(
          'scheduling.pm_occurrence',
          persisted.occurrenceId,
          persisted.auditSequence,
          { type: 'system', id: 'scheduling:pm-materializer' },
          'SCHEDULING_PM_OCCURRENCE_MISSED_OVERDUE',
          [{ field: 'scheduled_end_at_utc', after: endUtc.toISOString() }],
          currentNow,
          context,
        );
        return persisted;
      });
      return {
        nextWakeupAtUtc: this.computeNextWakeupIso(schedule, startUtc),
        occurrenceId: missed.occurrenceId,
      };
    }

    // 1. Check overlap_policy against previous occurrence
    const prevOcc = await this.store.findLatestOccurrenceForSchedule(
      schedule.scheduleId,
    );
    if (
      schedule.overlapPolicy === 'SKIP_IF_PREVIOUS_OPEN' &&
      prevOcc &&
      (prevOcc.status === 'MATERIALIZED' || prevOcc.status === 'OVERDUE')
    ) {
      const saved = await this.unitOfWork.run(async (context) => {
        if (
          prevOcc.status === 'MATERIALIZED' &&
          prevOcc.dueAtUtc.getTime() < currentNow.getTime()
        ) {
          await this.store.saveOccurrence(
            {
              ...prevOcc,
              status: 'OVERDUE',
              updatedAtUtc: currentNow,
            },
            context,
          );
        }

        const skipped: PmOccurrenceRecord = {
          occurrenceId: `pmo-${this.generateId()}`,
          scheduleId: schedule.scheduleId,
          occurrenceKey,
          scheduledStartAtUtc: startUtc,
          scheduledEndAtUtc: endUtc,
          dueAtUtc: endUtc,
          status: 'SKIPPED_OVERLAP',
          ticketId: null,
          activityId: null,
          windowId: null,
          proposalId: null,
          conflictFindings: [],
          updatedAtUtc: currentNow,
          auditSequence: 1,
        };
        const persisted = await this.store.saveOccurrence(skipped, context);
        await this.advanceScheduleNextRun(
          schedule,
          startUtc,
          currentNow,
          context,
        );
        await this.appendAudit(
          'scheduling.pm_occurrence',
          persisted.occurrenceId,
          persisted.auditSequence,
          { type: 'system', id: 'scheduling:pm-materializer' },
          'SCHEDULING_PM_OCCURRENCE_SKIPPED_OVERLAP',
          [{ field: 'previous_occurrence_id', after: prevOcc.occurrenceId }],
          currentNow,
          context,
        );
        return persisted;
      });

      return {
        nextWakeupAtUtc: this.computeNextWakeupIso(schedule, startUtc),
        occurrenceId: saved.occurrenceId,
      };
    }

    // 2. Evaluate guardrails when auto-creating a Maintenance Window
    const graphSnapshot = await this.assetGraph.getSnapshot();
    const resolvedAssetRefs = expandScopeToAssetRefs(
      schedule.scopeType,
      schedule.scopeIds,
      graphSnapshot,
    );

    if (schedule.windowPolicy === 'AUTO_CREATE') {
      const [activeFreezes, overlappingWindows, policyDoc] = await Promise.all([
        this.store.findOverlappingActiveFreezes(startUtc, endUtc),
        this.store.findOverlappingWindows(startUtc, endUtc),
        this.store.findPolicy(DEFAULT_SCHEDULING_POLICY_ID),
      ]);
      const policy =
        policyDoc ?? createDefaultSchedulingPolicy(this.dcTimezone, currentNow);
      const evaluation = evaluateWindowGuardrails({
        scopeType: schedule.scopeType,
        scopeIds: schedule.scopeIds,
        startsAtUtc: startUtc,
        endsAtUtc: endUtc,
        graphSnapshot,
        activeFreezes,
        overlappingWindows,
        preferredHours: policy.preferredHours,
        maxConcurrentWindowsPerRack: policy.maxConcurrentWindowsPerRack,
        dcTimezone: this.dcTimezone,
      });

      if (evaluation.hardBlocks.length > 0) {
        const occId = `pmo-${this.generateId()}`;
        const blocked = await this.unitOfWork.run(async (context) => {
          const record: PmOccurrenceRecord = {
            occurrenceId: occId,
            scheduleId: schedule.scheduleId,
            occurrenceKey,
            scheduledStartAtUtc: startUtc,
            scheduledEndAtUtc: endUtc,
            dueAtUtc: endUtc,
            status: 'BLOCKED_CONFLICT',
            ticketId: null,
            activityId: null,
            windowId: null,
            proposalId: null,
            conflictFindings: evaluation.hardBlocks,
            updatedAtUtc: currentNow,
            auditSequence: 1,
          };
          const persisted = await this.store.saveOccurrence(record, context);
          await this.advanceScheduleNextRun(
            schedule,
            startUtc,
            currentNow,
            context,
          );
          await this.appendAudit(
            'scheduling.pm_occurrence',
            persisted.occurrenceId,
            persisted.auditSequence,
            { type: 'system', id: 'scheduling:pm-materializer' },
            'SCHEDULING_PM_OCCURRENCE_BLOCKED_CONFLICT',
            [{ field: 'conflicts', after: evaluation.hardBlocks.length }],
            currentNow,
            context,
          );
          return persisted;
        });

        const searchTo = new Date(startUtc.getTime() + 7 * 86_400_000);
        const proposal = await this.proposals.requestProposal(
          {
            target_asset_refs: resolvedAssetRefs,
            duration_minutes: schedule.durationMinutes,
            search_from_utc: currentNow.toISOString(),
            search_to_utc: searchTo.toISOString(),
            urgency: 'ROUTINE',
            trigger_source: 'PM_CONFLICT',
            pm_occurrence_id: blocked.occurrenceId,
          },
          { type: 'system', id: 'scheduling:pm-materializer' },
          `pm-conflict:${schedule.scheduleId}:${occurrenceKey}`,
        );

        await this.unitOfWork.run(async (context) => {
          await this.store.saveOccurrence(
            {
              ...blocked,
              proposalId: String(proposal.proposal_id),
              updatedAtUtc: this.now(),
            },
            context,
          );
        });

        return {
          nextWakeupAtUtc: this.computeNextWakeupIso(schedule, startUtc),
          occurrenceId: blocked.occurrenceId,
        };
      }
    }

    // 3. Require TicketModule for MaintenanceActivity invariant
    if (!this.ticketCommands) {
      throw new SchedulingDependencyUnavailableError(
        'TICKET_INTEGRATION_UNAVAILABLE',
        'PM Schedule materialization requires Ticket integration (TICKET_API_ENABLED=true)',
      );
    }

    const assetIds = resolvedAssetRefs.map((ref) =>
      ref.startsWith('asset:') ? ref.slice('asset:'.length) : ref,
    );

    const ticket = await this.ticketCommands.createTicket({
      actor_user_id: schedule.defaultBusinessOwnerUserId,
      idempotency_key: `pm:${schedule.scheduleId}:${occurrenceKey}:ticket`,
      title: `[PM] ${schedule.title} (${occurrenceKey.slice(0, 10)})`,
      description:
        schedule.description ??
        `Scheduled Preventive Maintenance occurrence ${occurrenceKey}`,
      priority_id: schedule.priorityId,
      business_owner_user_id: schedule.defaultBusinessOwnerUserId,
      assignee_user_id: schedule.defaultAssigneeUserId,
      asset_ids: assetIds,
    });

    let createdWindowId: string | null = null;
    if (schedule.windowPolicy === 'AUTO_CREATE') {
      const win = await this.windows.create(
        {
          title: `[PM Window] ${schedule.title}`,
          reason: `Auto-created for PM Schedule ${schedule.scheduleId} (${occurrenceKey})`,
          scope_type: schedule.scopeType,
          scope_ids: schedule.scopeIds,
          starts_at_utc: startUtc.toISOString(),
          ends_at_utc: endUtc.toISOString(),
          ticket_id: ticket.ticket_id,
          source: 'PM_SCHEDULE',
          source_ref_id: schedule.scheduleId,
        },
        { type: 'system', id: 'scheduling:pm-materializer' },
        `pm:${schedule.scheduleId}:${occurrenceKey}:window`,
      );
      createdWindowId = String(win.window_id);
    }

    const activity = await this.maintenanceCommands.createScheduledActivity(
      {
        ticket_id: ticket.ticket_id,
        title: `[PM] ${schedule.title}`,
        description: schedule.description,
        asset_ids: assetIds,
        requires_asset_lock: schedule.assetLockPolicy === 'LOCK_ON_START',
        assigned_to: schedule.defaultAssigneeUserId,
        steps: schedule.checklistTemplate.map((s) => ({
          step_id: s.stepId ?? undefined,
          title: s.title,
          runbook_ref: s.runbookRef,
        })),
        schedule_id: schedule.scheduleId,
        occurrence_id: occurrenceKey,
        maintenance_window_id: createdWindowId,
        scheduled_start_at_utc: startUtc.toISOString(),
        scheduled_end_at_utc: endUtc.toISOString(),
        due_at_utc: endUtc.toISOString(),
      },
      { type: 'system', id: 'scheduling:pm-materializer' },
      `pm:${schedule.scheduleId}:${occurrenceKey}:activity`,
    );

    const materialized = await this.unitOfWork.run(async (context) => {
      const occ: PmOccurrenceRecord = {
        occurrenceId: `pmo-${this.generateId()}`,
        scheduleId: schedule.scheduleId,
        occurrenceKey,
        scheduledStartAtUtc: startUtc,
        scheduledEndAtUtc: endUtc,
        dueAtUtc: endUtc,
        status: 'MATERIALIZED',
        ticketId: ticket.ticket_id,
        activityId: activity.activity_id,
        windowId: createdWindowId,
        proposalId: null,
        conflictFindings: [],
        updatedAtUtc: currentNow,
        auditSequence: 1,
      };
      const persisted = await this.store.saveOccurrence(occ, context);
      await this.advanceScheduleNextRun(
        schedule,
        startUtc,
        currentNow,
        context,
      );

      const fact: SchedulingPmMaterializedFact = {
        event_id: this.generateId(),
        event_type: SCHEDULING_PM_OCCURRENCE_MATERIALIZED_EVENT_TYPE,
        event_version: SCHEDULING_EVENT_VERSION,
        producer: 'scheduling',
        occurred_at: currentNow.toISOString(),
        resource: {
          type: 'scheduling.pm_occurrence',
          id: persisted.occurrenceId,
          sequence: persisted.auditSequence,
        },
        payload: {
          schedule_id: schedule.scheduleId,
          occurrence_id: persisted.occurrenceId,
          ticket_id: ticket.ticket_id,
          activity_id: activity.activity_id,
          window_id: createdWindowId,
        },
        context: {},
      };
      await this.outbox.append(fact, context);

      await this.appendAudit(
        'scheduling.pm_occurrence',
        persisted.occurrenceId,
        persisted.auditSequence,
        { type: 'system', id: 'scheduling:pm-materializer' },
        'SCHEDULING_PM_OCCURRENCE_MATERIALIZED',
        [
          { field: 'ticket_id', after: ticket.ticket_id },
          { field: 'activity_id', after: activity.activity_id },
        ],
        currentNow,
        context,
      );

      return persisted;
    });

    return {
      nextWakeupAtUtc: this.computeNextWakeupIso(schedule, startUtc),
      occurrenceId: materialized.occurrenceId,
    };
  }

  private async advanceScheduleNextRun(
    schedule: PmScheduleRecord,
    afterUtc: Date,
    now: Date,
    context: Parameters<OutboxWriterPort['append']>[1],
  ): Promise<void> {
    const parsed = parseRrule(schedule.rrule);
    const nextRun = computeNextOccurrenceUtc({
      rrule: parsed,
      afterUtc,
      anchorUtc: schedule.createdAtUtc,
      dcTimezone: this.dcTimezone,
    });
    await this.store.savePmSchedule(
      {
        ...schedule,
        nextRunAtUtc: nextRun,
        updatedAtUtc: now,
      },
      context,
    );
  }

  private computeNextWakeupIso(
    schedule: PmScheduleRecord,
    afterUtc: Date,
  ): string | null {
    const parsed = parseRrule(schedule.rrule);
    const nextRun = computeNextOccurrenceUtc({
      rrule: parsed,
      afterUtc,
      anchorUtc: schedule.createdAtUtc,
      dcTimezone: this.dcTimezone,
    });
    if (!nextRun) return null;
    const wakeupMs = Math.max(
      this.now().getTime(),
      nextRun.getTime() - schedule.leadTimeMinutes * 60_000,
    );
    return new Date(wakeupMs).toISOString();
  }

  private async appendAudit(
    resourceType: string,
    resourceId: string,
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
      resource: { type: resourceType, id: resourceId, sequence },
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

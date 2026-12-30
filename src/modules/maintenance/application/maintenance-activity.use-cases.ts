import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { createHash, randomUUID } from 'node:crypto';
import {
  ASSET_TOPOLOGY_MAINTENANCE_COMMANDS_PORT,
  ASSET_TOPOLOGY_QR_RESOLVER_PORT,
  type AssetId,
  type AssetTopologyMaintenanceCommands,
  type AssetTopologyQrResolverPort,
} from '@modules/asset-topology';
import {
  INCIDENT_LIFECYCLE_COMMANDS_PORT,
  type IncidentLifecycleCommandsPort,
} from '@modules/incidents';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
  OUTBOX_WRITER_PORT,
  UNIT_OF_WORK_PORT,
  type AuditFactV2,
  type OutboxWriterPort,
  type UnitOfWorkContext,
  type UnitOfWorkPort,
} from '@platform/events';
import {
  MAINTENANCE_ACTIVITY_CREATED_EVENT_TYPE,
  MAINTENANCE_ACTIVITY_CREATED_EVENT_VERSION,
  type MaintenanceActivityCreatedFact,
  type MaintenanceOutcome,
  type MaintenanceStepStatus,
} from '../contracts/v1/maintenance-activity.v1';
import {
  REALTIME_EVENT_PUBLISHER_PORT,
  type PlatformRealtimePublisherPort,
} from '@platform/realtime';
import {
  abortMaintenanceActivity,
  appendMaintenanceEvidenceRef,
  appendMaintenanceQrVerification,
  cancelMaintenanceActivity,
  completeMaintenanceActivity,
  recordMaintenanceStep,
  startMaintenanceActivity,
  type MaintenanceActivityRecord,
  type MaintenanceStepRecord,
} from '../domain/maintenance-activity';
import {
  MAINTENANCE_TICKET_ACCESS_PORT,
  type MaintenanceTicketAccessPort,
} from '../contracts/maintenance-ticket-access.port';
import {
  MaintenanceIdempotencyConflictError,
  MaintenanceNotFoundError,
  MaintenanceTicketAccessDeniedError,
  MaintenanceTicketNotFoundError,
  MaintenanceValidationError,
} from '../domain/maintenance.errors';
import { serializeMaintenanceActivity } from './maintenance-serializer';
import type {
  ListMaintenanceFilter,
  ListMaintenancePage,
  MaintenanceStorePort,
} from './maintenance-store.port';
import {
  MAINTENANCE_CLOCK,
  MAINTENANCE_ID_GENERATOR,
  MAINTENANCE_STORE,
} from './maintenance-store.token';

export interface MaintenanceActor {
  readonly type: string;
  readonly id: string;
  readonly role?: string;
  readonly context?: {
    readonly request_id?: string;
    readonly trace_id?: string;
  };
}

export interface CreateMaintenanceInput {
  readonly ticket_id: number;
  readonly incident_id?: string | null;
  readonly title: string;
  readonly description?: string | null;
  readonly asset_ids: readonly string[];
  readonly requires_asset_lock?: boolean;
  readonly assigned_to?: string | null;
  readonly schedule_id?: string | null;
  readonly occurrence_id?: string | null;
  readonly maintenance_window_id?: string | null;
  readonly scheduled_start_at_utc?: string | null;
  readonly scheduled_end_at_utc?: string | null;
  readonly due_at_utc?: string | null;
  readonly steps?: readonly {
    readonly step_id?: string;
    readonly title: string;
    readonly runbook_ref?: string | null;
  }[];
}

type SerializedActivity = ReturnType<typeof serializeMaintenanceActivity>;

/**
 * Application service governing Ticket-driven Maintenance Activities.
 *
 * Invariants:
 * - Asset locking (`MAINTENANCE`) is opt-in via `requiresAssetLock` and occurs on `start`.
 * - If locking asset N fails during `start`, previously locked assets are best-effort
 *   restored to `ACTIVE` (when no other locking activity shares them) and the activity
 *   reverts to `PLANNED`.
 * - `complete` unlocks an asset back to `ACTIVE` only when no other locking `IN_PROGRESS`
 *   activity still references it.
 * - `abort` NEVER auto-unlocks assets; `cancel` NEVER touches asset lifecycle state.
 * - Completing or aborting NEVER auto-resolves an Incident or auto-closes a Ticket.
 */
@Injectable()
export class MaintenanceActivityUseCases {
  private readonly logger = new Logger(MaintenanceActivityUseCases.name);

  constructor(
    @Inject(MAINTENANCE_STORE) private readonly store: MaintenanceStorePort,
    @Inject(ASSET_TOPOLOGY_MAINTENANCE_COMMANDS_PORT)
    private readonly assetMaintenance: AssetTopologyMaintenanceCommands,
    @Inject(INCIDENT_LIFECYCLE_COMMANDS_PORT)
    private readonly incidentLifecycle: IncidentLifecycleCommandsPort,
    @Inject(UNIT_OF_WORK_PORT) private readonly unitOfWork: UnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT) private readonly outbox: OutboxWriterPort,
    @Inject(MAINTENANCE_CLOCK)
    private readonly now: () => Date = () => new Date(),
    @Inject(MAINTENANCE_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
    @Optional()
    @Inject(MAINTENANCE_TICKET_ACCESS_PORT)
    private readonly directTicketAccess?: MaintenanceTicketAccessPort,
    @Optional()
    private readonly moduleRef?: ModuleRef,
    @Optional()
    @Inject(REALTIME_EVENT_PUBLISHER_PORT)
    private readonly realtime?: PlatformRealtimePublisherPort,
    @Optional()
    @Inject(ASSET_TOPOLOGY_QR_RESOLVER_PORT)
    private readonly qrResolver?: AssetTopologyQrResolverPort,
  ) {}

  private getTicketAccess(): MaintenanceTicketAccessPort | undefined {
    if (this.directTicketAccess) {
      return this.directTicketAccess;
    }
    if (!this.moduleRef) {
      return undefined;
    }
    try {
      return this.moduleRef.get<MaintenanceTicketAccessPort>(
        MAINTENANCE_TICKET_ACCESS_PORT,
        { strict: false },
      );
    } catch {
      return undefined;
    }
  }

  private async verifyExecutionAccess(
    current: MaintenanceActivityRecord,
    actor: MaintenanceActor,
  ): Promise<boolean> {
    const ticketAccess = this.getTicketAccess();
    if (ticketAccess && actor.role === 'TECHNICIAN') {
      const check = await ticketAccess.verifyTicketAccess(
        actor.id,
        current.ticketId,
      );
      if (check.status !== 'allowed') {
        throw new MaintenanceTicketAccessDeniedError(current.ticketId);
      }
    }
    return Boolean(
      actor.role &&
      actor.role !== 'TECHNICIAN' &&
      current.assignedTo &&
      current.assignedTo !== actor.id,
    );
  }

  list(filter: ListMaintenanceFilter): Promise<ListMaintenancePage> {
    return this.store.list(filter);
  }

  async getDetail(activityId: string): Promise<SerializedActivity> {
    const activity = await this.store.findById(activityId);
    if (!activity) {
      throw new MaintenanceNotFoundError(activityId);
    }
    return serializeMaintenanceActivity(activity);
  }

  async create(
    input: CreateMaintenanceInput,
    actor: MaintenanceActor,
    idempotencyKey?: string,
  ): Promise<SerializedActivity> {
    const uniqueAssetIds = [...new Set(input.asset_ids.map((id) => id.trim()))];
    if (input.requires_asset_lock && uniqueAssetIds.length === 0) {
      throw new MaintenanceValidationError(
        'requires_asset_lock=true requires at least one asset_id',
      );
    }

    const scheduledStartAtUtc = input.scheduled_start_at_utc
      ? new Date(input.scheduled_start_at_utc)
      : null;
    const scheduledEndAtUtc = input.scheduled_end_at_utc
      ? new Date(input.scheduled_end_at_utc)
      : null;
    const dueAtUtc = input.due_at_utc ? new Date(input.due_at_utc) : null;

    if (
      scheduledStartAtUtc &&
      scheduledEndAtUtc &&
      scheduledEndAtUtc.getTime() <= scheduledStartAtUtc.getTime()
    ) {
      throw new MaintenanceValidationError(
        'scheduled_end_at_utc must be after scheduled_start_at_utc',
      );
    }

    let resolvedAssignedTo = input.assigned_to ?? null;
    const ticketAccess = this.getTicketAccess();
    if (ticketAccess) {
      const access = await ticketAccess.verifyTicketAccess(
        actor.id,
        input.ticket_id,
      );
      if (access.status !== 'allowed') {
        if (access.status === 'not_found') {
          throw new MaintenanceTicketNotFoundError(input.ticket_id);
        }
        throw new MaintenanceTicketAccessDeniedError(input.ticket_id);
      }
      if (resolvedAssignedTo === null) {
        resolvedAssignedTo = access.assignedToUserId ?? null;
      }
    }

    const created = await this.runIdempotentOperation(
      'create',
      idempotencyKey,
      input,
      async (context) => {
        const currentNow = this.now();
        const activityId = `maint-${this.generateId()}`;
        const steps: MaintenanceStepRecord[] = (input.steps ?? []).map(
          (step, index) => ({
            stepId: step.step_id?.trim() || `step-${index + 1}`,
            title: step.title,
            runbookRef: step.runbook_ref ?? null,
            status: 'PENDING',
            note: null,
            recordedBy: null,
            recordedAt: null,
          }),
        );

        const record: MaintenanceActivityRecord = {
          activityId,
          ticketId: input.ticket_id,
          incidentId: input.incident_id ?? null,
          title: input.title,
          description: input.description ?? null,
          status: 'PLANNED',
          assetIds: uniqueAssetIds,
          requiresAssetLock: input.requires_asset_lock ?? false,
          steps,
          qrVerifications: [],
          evidenceRefs: [],
          outcome: null,
          outcomeNote: null,
          abortReason: null,
          cancelReason: null,
          assignedTo: resolvedAssignedTo,
          scheduleId: input.schedule_id ?? null,
          occurrenceId: input.occurrence_id ?? null,
          maintenanceWindowId: input.maintenance_window_id ?? null,
          scheduledStartAtUtc,
          scheduledEndAtUtc,
          dueAtUtc,
          createdBy: actor.id,
          startedBy: null,
          completedBy: null,
          createdAt: currentNow,
          startedAt: null,
          completedAt: null,
          updatedAt: currentNow,
          auditSequence: 1,
        };

        const saved = await this.store.save(record, context);

        if (saved.incidentId) {
          await this.incidentLifecycle.markRemediating(
            saved.incidentId,
            saved.activityId,
            saved.ticketId,
            { type: actor.type, id: actor.id },
            context,
          );
        }

        const createdFact: MaintenanceActivityCreatedFact = {
          event_id: this.generateId(),
          event_type: MAINTENANCE_ACTIVITY_CREATED_EVENT_TYPE,
          event_version: MAINTENANCE_ACTIVITY_CREATED_EVENT_VERSION,
          producer: 'maintenance',
          occurred_at: currentNow.toISOString(),
          resource: {
            type: 'maintenance.activity',
            id: saved.activityId,
            sequence: saved.auditSequence,
          },
          payload: {
            activity_id: saved.activityId,
            ticket_id: saved.ticketId,
            incident_id: saved.incidentId,
            actor_id: actor.id,
            schedule_id: saved.scheduleId,
            occurrence_id: saved.occurrenceId,
            maintenance_window_id: saved.maintenanceWindowId,
          },
          context: actor.context ?? {},
        };

        await this.outbox.append(createdFact, context);
        await this.outbox.append(
          this.auditFact(
            saved,
            actor,
            'maintenance.activity.created',
            [
              { field: 'status', after: saved.status },
              { field: 'ticket_id', after: saved.ticketId },
              { field: 'requires_asset_lock', after: saved.requiresAssetLock },
            ],
            currentNow,
          ),
          context,
        );

        return serializeMaintenanceActivity(saved);
      },
    );
    await this.emitRealtime('maintenance.activity.created', created);
    return created;
  }

  async start(
    activityId: string,
    actor: MaintenanceActor,
    idempotencyKey?: string,
  ): Promise<SerializedActivity> {
    const operation = 'start';
    const payloadHash = idempotencyKey
      ? computePayloadHash(operation, { activityId })
      : null;

    if (idempotencyKey && payloadHash) {
      const cached = await this.store.findIdempotency(idempotencyKey);
      if (cached) {
        assertIdempotencyMatch(cached, operation, payloadHash, idempotencyKey);
        return cached.responsePayload as unknown as SerializedActivity;
      }
    }

    const { previous, saved } = await this.unitOfWork.run(async (context) => {
      const current = await this.requireActivity(activityId, context);
      const assigneeOverride = await this.verifyExecutionAccess(current, actor);
      const currentNow = this.now();
      const next = startMaintenanceActivity(current, actor.id, currentNow);
      const persisted = await this.store.save(next, context);

      await this.outbox.append(
        this.auditFact(
          persisted,
          actor,
          'maintenance.activity.started',
          [
            {
              field: 'status',
              before: current.status,
              after: persisted.status,
            },
            {
              field: 'requires_asset_lock',
              after: persisted.requiresAssetLock,
            },
            ...(assigneeOverride
              ? [{ field: 'assignee_override', after: true }]
              : []),
          ],
          currentNow,
        ),
        context,
      );
      return { previous: current, saved: persisted };
    });

    if (saved.requiresAssetLock) {
      const lockedAssetIds: string[] = [];
      try {
        for (const assetId of saved.assetIds) {
          await this.assetMaintenance.requestMaintenanceStateChange(
            {
              assetId: assetId as AssetId,
              targetState: 'MAINTENANCE',
              source: { type: 'maintenance_activity', id: saved.activityId },
            },
            actor,
          );
          lockedAssetIds.push(assetId);
        }
      } catch (error) {
        await this.rollbackPartialStart(previous, saved, lockedAssetIds, actor);
        throw error;
      }
    }

    const response = serializeMaintenanceActivity(saved);
    if (idempotencyKey && payloadHash) {
      await this.unitOfWork.run((context) =>
        this.store.saveIdempotency(
          {
            key: idempotencyKey,
            operation,
            payloadHash,
            responsePayload: response,
          },
          context,
        ),
      );
    }
    await this.emitRealtime('maintenance.activity.started', response);
    return response;
  }

  async recordStep(
    activityId: string,
    stepId: string,
    status: MaintenanceStepStatus,
    note: string | null | undefined,
    actor: MaintenanceActor,
  ): Promise<SerializedActivity> {
    const response = await this.unitOfWork.run(async (context) => {
      const current = await this.requireActivity(activityId, context);
      const assigneeOverride = await this.verifyExecutionAccess(current, actor);
      const currentNow = this.now();
      const next = recordMaintenanceStep(
        current,
        stepId,
        status,
        note ?? null,
        actor.id,
        currentNow,
      );
      const saved = await this.store.save(next, context);

      await this.outbox.append(
        this.auditFact(
          saved,
          actor,
          'maintenance.activity.step_recorded',
          [
            { field: 'step_id', after: stepId },
            { field: 'step_status', after: status },
            ...(assigneeOverride
              ? [{ field: 'assignee_override', after: true }]
              : []),
          ],
          currentNow,
        ),
        context,
      );
      return serializeMaintenanceActivity(saved);
    });
    await this.emitRealtime('maintenance.activity.step_recorded', response, {
      step_id: stepId,
      step_status: status,
    });
    return response;
  }

  async complete(
    activityId: string,
    outcome: MaintenanceOutcome,
    outcomeNote: string | null | undefined,
    actor: MaintenanceActor,
    idempotencyKey?: string,
  ): Promise<SerializedActivity> {
    const operation = 'complete';
    const payloadHash = idempotencyKey
      ? computePayloadHash(operation, {
          activityId,
          outcome,
          outcomeNote: outcomeNote ?? null,
        })
      : null;

    if (idempotencyKey && payloadHash) {
      const cached = await this.store.findIdempotency(idempotencyKey);
      if (cached) {
        assertIdempotencyMatch(cached, operation, payloadHash, idempotencyKey);
        return cached.responsePayload as unknown as SerializedActivity;
      }
    }

    const { saved, assetIdsToUnlock } = await this.unitOfWork.run(
      async (context) => {
        const current = await this.requireActivity(activityId, context);
        const assigneeOverride = await this.verifyExecutionAccess(
          current,
          actor,
        );
        const currentNow = this.now();
        const next = completeMaintenanceActivity(
          current,
          outcome,
          outcomeNote ?? null,
          actor.id,
          currentNow,
        );
        const persisted = await this.store.save(next, context);

        const toUnlock: string[] = [];
        if (persisted.requiresAssetLock) {
          for (const assetId of persisted.assetIds) {
            const others =
              await this.store.countOtherInProgressLockingActivities(
                assetId,
                persisted.activityId,
                context,
              );
            if (others === 0) {
              toUnlock.push(assetId);
            }
          }
        }

        await this.outbox.append(
          this.auditFact(
            persisted,
            actor,
            'maintenance.activity.completed',
            [
              {
                field: 'status',
                before: current.status,
                after: persisted.status,
              },
              { field: 'outcome', after: outcome },
              ...(assigneeOverride
                ? [{ field: 'assignee_override', after: true }]
                : []),
            ],
            currentNow,
          ),
          context,
        );

        const responsePayload = serializeMaintenanceActivity(persisted);
        if (idempotencyKey && payloadHash) {
          await this.store.saveIdempotency(
            {
              key: idempotencyKey,
              operation,
              payloadHash,
              responsePayload,
            },
            context,
          );
        }
        return { saved: persisted, assetIdsToUnlock: toUnlock };
      },
    );

    for (const assetId of assetIdsToUnlock) {
      await this.assetMaintenance.requestMaintenanceStateChange(
        {
          assetId: assetId as AssetId,
          targetState: 'ACTIVE',
          source: { type: 'maintenance_activity', id: saved.activityId },
        },
        actor,
      );
    }

    const response = serializeMaintenanceActivity(saved);
    await this.emitRealtime('maintenance.activity.completed', response);
    return response;
  }

  async abort(
    activityId: string,
    reason: string,
    actor: MaintenanceActor,
    idempotencyKey?: string,
  ): Promise<SerializedActivity> {
    const response = await this.runIdempotentOperation(
      'abort',
      idempotencyKey,
      { activityId, reason },
      async (context) => {
        const current = await this.requireActivity(activityId, context);
        const currentNow = this.now();
        const next = abortMaintenanceActivity(current, reason, currentNow);
        const saved = await this.store.save(next, context);

        await this.outbox.append(
          this.auditFact(
            saved,
            actor,
            'maintenance.activity.aborted',
            [
              { field: 'status', before: current.status, after: saved.status },
              { field: 'abort_reason', after: reason },
            ],
            currentNow,
          ),
          context,
        );
        return serializeMaintenanceActivity(saved);
      },
    );
    await this.emitRealtime('maintenance.activity.aborted', response);
    return response;
  }

  async cancel(
    activityId: string,
    reason: string,
    actor: MaintenanceActor,
    idempotencyKey?: string,
  ): Promise<SerializedActivity> {
    const response = await this.runIdempotentOperation(
      'cancel',
      idempotencyKey,
      { activityId, reason },
      async (context) => {
        const current = await this.requireActivity(activityId, context);
        const currentNow = this.now();
        const next = cancelMaintenanceActivity(current, reason, currentNow);
        const saved = await this.store.save(next, context);

        await this.outbox.append(
          this.auditFact(
            saved,
            actor,
            'maintenance.activity.cancelled',
            [
              { field: 'status', before: current.status, after: saved.status },
              { field: 'cancel_reason', after: reason },
            ],
            currentNow,
          ),
          context,
        );
        return serializeMaintenanceActivity(saved);
      },
    );
    await this.emitRealtime('maintenance.activity.cancelled', response);
    return response;
  }

  async verifyQr(
    activityId: string,
    input: { readonly qr_value: string; readonly asset_id?: string | null },
    actor: MaintenanceActor,
  ): Promise<SerializedActivity> {
    const resolved = (await this.qrResolver?.resolve(input.qr_value)) ?? null;
    const response = await this.unitOfWork.run(async (context) => {
      const current = await this.requireActivity(activityId, context);
      const assigneeOverride = await this.verifyExecutionAccess(current, actor);
      const currentNow = this.now();
      const targetAssetId = input.asset_id ?? null;
      const matched = Boolean(
        resolved &&
        resolved.target_type === 'asset' &&
        (targetAssetId
          ? resolved.target_id === targetAssetId
          : current.assetIds.includes(resolved.target_id)),
      );
      const verification = {
        verificationId: `qr-${this.generateId()}`,
        assetId: targetAssetId ?? (matched ? resolved!.target_id : null),
        qrValue: input.qr_value,
        matched,
        resolvedTargetType: resolved?.target_type ?? null,
        resolvedTargetId: resolved?.target_id ?? null,
        verifiedBy: actor.id,
        verifiedAt: currentNow,
      };
      const next = appendMaintenanceQrVerification(current, verification);
      const saved = await this.store.save(next, context);

      await this.outbox.append(
        this.auditFact(
          saved,
          actor,
          'maintenance.activity.qr_verified',
          [
            { field: 'qr_matched', after: matched },
            { field: 'asset_id', after: verification.assetId },
            ...(assigneeOverride
              ? [{ field: 'assignee_override', after: true }]
              : []),
          ],
          currentNow,
        ),
        context,
      );
      return serializeMaintenanceActivity(saved);
    });
    const lastVerification =
      response.qr_verifications[response.qr_verifications.length - 1];
    await this.emitRealtime('maintenance.activity.qr_verified', response, {
      matched: lastVerification?.matched ?? false,
      asset_id: lastVerification?.asset_id ?? null,
    });
    return response;
  }

  async addEvidence(
    activityId: string,
    input: {
      readonly ref: string;
      readonly label?: string | null;
      readonly media_type?: string | null;
      readonly step_id?: string | null;
    },
    actor: MaintenanceActor,
  ): Promise<SerializedActivity> {
    const response = await this.unitOfWork.run(async (context) => {
      const current = await this.requireActivity(activityId, context);
      const assigneeOverride = await this.verifyExecutionAccess(current, actor);
      const currentNow = this.now();
      const evidence = {
        evidenceId: `ev-${this.generateId()}`,
        ref: input.ref,
        label: input.label ?? null,
        mediaType: input.media_type ?? null,
        stepId: input.step_id ?? null,
        addedBy: actor.id,
        addedAt: currentNow,
      };
      const next = appendMaintenanceEvidenceRef(current, evidence);
      const saved = await this.store.save(next, context);

      await this.outbox.append(
        this.auditFact(
          saved,
          actor,
          'maintenance.activity.evidence_added',
          [
            { field: 'evidence_id', after: evidence.evidenceId },
            { field: 'evidence_ref', after: evidence.ref },
            ...(evidence.stepId
              ? [{ field: 'step_id', after: evidence.stepId }]
              : []),
            ...(assigneeOverride
              ? [{ field: 'assignee_override', after: true }]
              : []),
          ],
          currentNow,
        ),
        context,
      );
      return serializeMaintenanceActivity(saved);
    });
    await this.emitRealtime('maintenance.activity.evidence_added', response, {
      evidence_count: response.evidence_refs.length,
    });
    return response;
  }

  private async emitRealtime(
    type: string,
    activity: SerializedActivity,
    extra: Readonly<Record<string, unknown>> = {},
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
        entity_id: activity.activity_id,
        payload: {
          activity_id: activity.activity_id,
          ticket_id: activity.ticket_id,
          status: activity.status,
          asset_ids: activity.asset_ids,
          outcome: activity.outcome,
          ...extra,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Realtime publish failed for ${type} on ${activity.activity_id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async rollbackPartialStart(
    previous: MaintenanceActivityRecord,
    saved: MaintenanceActivityRecord,
    lockedAssetIds: readonly string[],
    actor: MaintenanceActor,
  ): Promise<void> {
    for (const assetId of [...lockedAssetIds].reverse()) {
      try {
        const others = await this.store.countOtherInProgressLockingActivities(
          assetId,
          saved.activityId,
        );
        if (others === 0) {
          await this.assetMaintenance.requestMaintenanceStateChange(
            {
              assetId: assetId as AssetId,
              targetState: 'ACTIVE',
              source: { type: 'maintenance_activity', id: saved.activityId },
            },
            actor,
          );
        }
      } catch (rollbackError) {
        this.logger.warn(
          `Compensating unlock failed for asset ${assetId} on activity ${saved.activityId}: ${
            rollbackError instanceof Error
              ? rollbackError.message
              : String(rollbackError)
          }`,
        );
      }
    }

    try {
      await this.unitOfWork.run(async (context) => {
        const revertNow = this.now();
        const reverted: MaintenanceActivityRecord = {
          ...saved,
          status: previous.status,
          startedBy: previous.startedBy,
          startedAt: previous.startedAt,
          updatedAt: revertNow,
        };
        await this.store.save(reverted, context);
        await this.outbox.append(
          this.auditFact(
            reverted,
            actor,
            'maintenance.activity.start_rolled_back',
            [
              { field: 'status', before: saved.status, after: previous.status },
              { field: 'unlocked_asset_count', after: lockedAssetIds.length },
            ],
            revertNow,
          ),
          context,
        );
      });
    } catch (revertError) {
      this.logger.error(
        `Failed to revert activity ${saved.activityId} back to PLANNED: ${
          revertError instanceof Error
            ? revertError.message
            : String(revertError)
        }`,
      );
    }
  }

  private async runIdempotentOperation<
    TResponse extends Readonly<Record<string, unknown>>,
  >(
    operation: string,
    idempotencyKey: string | undefined,
    payloadInput: unknown,
    handler: (context: UnitOfWorkContext) => Promise<TResponse>,
  ): Promise<TResponse> {
    if (!idempotencyKey) {
      return this.unitOfWork.run(handler);
    }
    const payloadHash = computePayloadHash(operation, payloadInput);
    const cached = await this.store.findIdempotency(idempotencyKey);
    if (cached) {
      assertIdempotencyMatch(cached, operation, payloadHash, idempotencyKey);
      return cached.responsePayload as unknown as TResponse;
    }

    return this.unitOfWork.run(async (context) => {
      const cachedInTx = await this.store.findIdempotency(
        idempotencyKey,
        context,
      );
      if (cachedInTx) {
        assertIdempotencyMatch(
          cachedInTx,
          operation,
          payloadHash,
          idempotencyKey,
        );
        return cachedInTx.responsePayload as unknown as TResponse;
      }
      const responsePayload = await handler(context);
      await this.store.saveIdempotency(
        {
          key: idempotencyKey,
          operation,
          payloadHash,
          responsePayload,
        },
        context,
      );
      return responsePayload;
    });
  }

  private async requireActivity(
    activityId: string,
    context?: Parameters<MaintenanceStorePort['findById']>[1],
  ): Promise<MaintenanceActivityRecord> {
    const found = await this.store.findById(activityId, context);
    if (!found) {
      throw new MaintenanceNotFoundError(activityId);
    }
    return found;
  }

  private auditFact(
    activity: MaintenanceActivityRecord,
    actor: MaintenanceActor,
    action: string,
    changes: AuditFactV2['payload']['changes'],
    occurredAt: Date,
  ): AuditFactV2 {
    return {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: 'maintenance',
      occurred_at: occurredAt.toISOString(),
      resource: {
        type: 'maintenance.activity',
        id: activity.activityId,
        sequence: activity.auditSequence,
      },
      payload: {
        actor: { type: actor.type, id: actor.id },
        action,
        changes,
      },
      context: actor.context ?? {},
    };
  }
}

function computePayloadHash(operation: string, payloadInput: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify({ operation, payloadInput }))
    .digest('hex');
}

function assertIdempotencyMatch(
  cached: { readonly operation: string; readonly payloadHash: string },
  operation: string,
  payloadHash: string,
  key: string,
): void {
  if (cached.operation !== operation || cached.payloadHash !== payloadHash) {
    throw new MaintenanceIdempotencyConflictError(key);
  }
}

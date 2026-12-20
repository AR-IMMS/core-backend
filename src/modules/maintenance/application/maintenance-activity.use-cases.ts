import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  ASSET_TOPOLOGY_MAINTENANCE_COMMANDS_PORT,
  type AssetId,
  type AssetTopologyMaintenanceCommands,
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
  type UnitOfWorkPort,
} from '@platform/events';
import type {
  MaintenanceOutcome,
  MaintenanceStepStatus,
} from '../contracts/v1/maintenance-activity.v1';
import {
  abortMaintenanceActivity,
  cancelMaintenanceActivity,
  completeMaintenanceActivity,
  recordMaintenanceStep,
  startMaintenanceActivity,
  type MaintenanceActivityRecord,
  type MaintenanceStepRecord,
} from '../domain/maintenance-activity';
import {
  MaintenanceNotFoundError,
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
  readonly steps?: readonly {
    readonly step_id?: string;
    readonly title: string;
    readonly runbook_ref?: string | null;
  }[];
}

/**
 * Application service governing Ticket-driven Maintenance Activities.
 *
 * Invariants:
 * - Asset locking (`MAINTENANCE`) is opt-in via `requiresAssetLock` and occurs on `start`.
 * - `complete` unlocks an asset back to `ACTIVE` only when no other locking `IN_PROGRESS`
 *   activity still references it.
 * - `abort` NEVER auto-unlocks assets; `cancel` NEVER touches asset lifecycle state.
 * - Completing or aborting NEVER auto-resolves an Incident or auto-closes a Ticket.
 */
@Injectable()
export class MaintenanceActivityUseCases {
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
  ) {}

  list(filter: ListMaintenanceFilter): Promise<ListMaintenancePage> {
    return this.store.list(filter);
  }

  async getDetail(
    activityId: string,
  ): Promise<ReturnType<typeof serializeMaintenanceActivity>> {
    const activity = await this.store.findById(activityId);
    if (!activity) {
      throw new MaintenanceNotFoundError(activityId);
    }
    return serializeMaintenanceActivity(activity);
  }

  async create(
    input: CreateMaintenanceInput,
    actor: MaintenanceActor,
  ): Promise<ReturnType<typeof serializeMaintenanceActivity>> {
    const uniqueAssetIds = [...new Set(input.asset_ids.map((id) => id.trim()))];
    if (input.requires_asset_lock && uniqueAssetIds.length === 0) {
      throw new MaintenanceValidationError(
        'requires_asset_lock=true requires at least one asset_id',
      );
    }

    return this.unitOfWork.run(async (context) => {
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
        outcome: null,
        outcomeNote: null,
        abortReason: null,
        cancelReason: null,
        assignedTo: input.assigned_to ?? null,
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
    });
  }

  async start(
    activityId: string,
    actor: MaintenanceActor,
  ): Promise<ReturnType<typeof serializeMaintenanceActivity>> {
    const saved = await this.unitOfWork.run(async (context) => {
      const current = await this.requireActivity(activityId, context);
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
          ],
          currentNow,
        ),
        context,
      );
      return persisted;
    });

    if (saved.requiresAssetLock) {
      for (const assetId of saved.assetIds) {
        await this.assetMaintenance.requestMaintenanceStateChange(
          {
            assetId: assetId as AssetId,
            targetState: 'MAINTENANCE',
            source: { type: 'maintenance_activity', id: saved.activityId },
          },
          actor,
        );
      }
    }

    return serializeMaintenanceActivity(saved);
  }

  async recordStep(
    activityId: string,
    stepId: string,
    status: MaintenanceStepStatus,
    note: string | null | undefined,
    actor: MaintenanceActor,
  ): Promise<ReturnType<typeof serializeMaintenanceActivity>> {
    return this.unitOfWork.run(async (context) => {
      const current = await this.requireActivity(activityId, context);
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
          ],
          currentNow,
        ),
        context,
      );
      return serializeMaintenanceActivity(saved);
    });
  }

  async complete(
    activityId: string,
    outcome: MaintenanceOutcome,
    outcomeNote: string | null | undefined,
    actor: MaintenanceActor,
  ): Promise<ReturnType<typeof serializeMaintenanceActivity>> {
    const { saved, assetIdsToUnlock } = await this.unitOfWork.run(
      async (context) => {
        const current = await this.requireActivity(activityId, context);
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
            ],
            currentNow,
          ),
          context,
        );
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

    return serializeMaintenanceActivity(saved);
  }

  async abort(
    activityId: string,
    reason: string,
    actor: MaintenanceActor,
  ): Promise<ReturnType<typeof serializeMaintenanceActivity>> {
    return this.unitOfWork.run(async (context) => {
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
    });
  }

  async cancel(
    activityId: string,
    reason: string,
    actor: MaintenanceActor,
  ): Promise<ReturnType<typeof serializeMaintenanceActivity>> {
    return this.unitOfWork.run(async (context) => {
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

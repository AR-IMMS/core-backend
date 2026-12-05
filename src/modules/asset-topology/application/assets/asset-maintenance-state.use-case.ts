import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
  OUTBOX_WRITER_PORT,
  type AuditFactV2,
  type OutboxWriterPort,
  type UnitOfWorkContext,
} from '@platform/events';
import type {
  AssetTopologyCommandActor,
  AssetTopologyMaintenanceCommands,
  RequestAssetMaintenanceStateChange,
} from '../../contracts';
import { AssetReferenceNotFoundError } from './asset-registration.use-case';
import type { AssetStorePort } from './asset-store.port';
import { ASSET_STORE } from './asset-store.token';
import { ASSET_CLOCK, ASSET_ID_GENERATOR } from './asset-runtime.token';
import {
  AGENT_BINDING_QUERIES_PORT,
  type AgentBindingQueries,
} from '@modules/agent-management/contracts';
import { ASSET_PLACEMENT_STORE } from '../placements/asset-placement-store.token';
import type { AssetPlacementStorePort } from '../placements/asset-placement-store.port';
import { NodeLifecycleOrchestrator } from '../lifecycle/node-lifecycle-orchestrator';
import {
  NODE_LIFECYCLE_OPERATION_PORT,
  type NodeLifecycleOperationPort,
} from '../lifecycle/node-lifecycle-operation.port';
import {
  NodeLifecycleOperationNotFoundError,
  NodeLifecycleOperationUnavailableError,
} from '../lifecycle/node-lifecycle.errors';
import { DomainError } from '../../domain/shared/domain-error';

/** Persists Asset-owned maintenance state changes and their Audit Facts. */
@Injectable()
export class ChangeAssetMaintenanceStateUseCase implements AssetTopologyMaintenanceCommands {
  constructor(
    @Inject(ASSET_STORE) private readonly assets: AssetStorePort,
    @Inject(OUTBOX_WRITER_PORT) private readonly outbox: OutboxWriterPort,
    @Inject(ASSET_CLOCK) private readonly now: () => Date = () => new Date(),
    @Inject(ASSET_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
    private readonly lifecycle: NodeLifecycleOrchestrator,
    @Inject(NODE_LIFECYCLE_OPERATION_PORT)
    private readonly operations: NodeLifecycleOperationPort,
    @Inject(AGENT_BINDING_QUERIES_PORT)
    private readonly bindings: AgentBindingQueries,
    @Inject(ASSET_PLACEMENT_STORE)
    private readonly placements: AssetPlacementStorePort,
  ) {}

  async requestMaintenanceStateChange(
    request: RequestAssetMaintenanceStateChange,
    actor: AssetTopologyCommandActor,
  ): Promise<void> {
    await this.execute(request, actor);
  }

  /** Recover the original intent under the verified retry operator. */
  async resume(
    operationId: string,
    operator: AssetTopologyCommandActor,
  ): Promise<void> {
    const operation = await this.operations.findById(operationId);
    if (
      !operation ||
      (operation.action !== 'ENTER_MAINTENANCE' &&
        operation.action !== 'EXIT_MAINTENANCE')
    )
      throw new NodeLifecycleOperationNotFoundError();
    if (!operation.maintenanceIntent)
      throw new NodeLifecycleOperationUnavailableError();
    await this.execute(
      {
        assetId:
          operation.nodeId as RequestAssetMaintenanceStateChange['assetId'],
        targetState:
          operation.action === 'ENTER_MAINTENANCE' ? 'MAINTENANCE' : 'ACTIVE',
        source: operation.maintenanceIntent.source,
      },
      operator,
      operationId,
    );
  }

  private async execute(
    request: RequestAssetMaintenanceStateChange,
    actor: AssetTopologyCommandActor,
    operationId?: string,
  ): Promise<void> {
    await this.lifecycle.execute({
      nodeId: request.assetId,
      action:
        request.targetState === 'MAINTENANCE'
          ? 'ENTER_MAINTENANCE'
          : 'EXIT_MAINTENANCE',
      actor,
      ...(operationId ? { operationId } : {}),
      maintenanceIntent: { source: request.source, actor },
      change: async (context, operation) => {
        if (!operation.gate || !operation.maintenanceIntent)
          throw new NodeLifecycleOperationUnavailableError();
        if (
          !(await this.bindings.matchesActiveBindingForNode(
            request.assetId,
            operation.gate.activeBinding,
            context,
          ))
        )
          throw new DomainError(
            'MAINTENANCE_BINDING_SYNC_REQUIRED',
            'Fleet and Core binding generations must match',
          );
        await this.change(request, operation.maintenanceIntent.actor, context);
      },
      resolveGateCompletionState: async (context, operation, outcome) => {
        // Reopen only from the durable Core state, under the same Fleet fence.
        if (outcome === 'ABORT' && operation.gate?.previousState !== 'OPEN')
          return 'CLOSED';
        const current = await this.assets.findById(request.assetId, context);
        return current?.lifecycleState === 'ACTIVE' &&
          (await this.placements.findActiveByAsset(request.assetId, context))
          ? 'OPEN'
          : 'CLOSED';
      },
      isBusinessFailure: (error) =>
        error instanceof AssetReferenceNotFoundError ||
        error instanceof DomainError,
      recordAbort: async (context, operation, _operator, safeCode) => {
        if (!operation.maintenanceIntent)
          throw new NodeLifecycleOperationUnavailableError();
        const original = operation.maintenanceIntent.actor;
        await this.outbox.append(
          {
            event_id: this.generateId(),
            event_type: AUDIT_FACT_EVENT_TYPE,
            event_version: AUDIT_FACT_EVENT_VERSION_V2,
            producer: 'asset-topology',
            occurred_at: this.now().toISOString(),
            resource: {
              type: 'asset-topology.node-lifecycle-operation',
              id: operation.operationId,
              sequence: 1,
            },
            payload: {
              actor: { type: original.type, id: original.id },
              action: 'asset_topology.node_lifecycle.aborted',
              changes: [{ field: 'outcome', after: safeCode }],
            },
            context: original.context ?? {},
          },
          context,
        );
      },
    });
  }

  private async change(
    request: RequestAssetMaintenanceStateChange,
    actor: AssetTopologyCommandActor,
    context: UnitOfWorkContext,
  ): Promise<void> {
    const current = await this.assets.findById(request.assetId, context);
    if (!current) throw new AssetReferenceNotFoundError('Asset');

    const updated = current.changeMaintenanceState(request.targetState);
    if (updated === current) return;

    const sequence = await this.assets.save(updated, context);
    const changes: AuditFactV2['payload']['changes'] = [
      {
        field: 'lifecycle_state',
        before: current.lifecycleState,
        after: updated.lifecycleState,
      },
      {
        field: 'maintenance_state_change_source',
        after: request.source.type,
      },
      ...(request.source.type === 'maintenance_activity'
        ? [
            {
              field: 'maintenance_activity_id',
              after: request.source.id,
            },
          ]
        : request.source.ticketId
          ? [
              {
                field: 'maintenance_ticket_id',
                after: request.source.ticketId,
              },
            ]
          : []),
    ];
    await this.outbox.append(
      {
        event_id: this.generateId(),
        event_type: AUDIT_FACT_EVENT_TYPE,
        event_version: AUDIT_FACT_EVENT_VERSION_V2,
        producer: 'asset-topology',
        occurred_at: this.now().toISOString(),
        resource: { type: 'asset-topology.asset', id: updated.id, sequence },
        payload: {
          actor: { type: actor.type, id: actor.id },
          action: `asset_topology.asset.maintenance_state_changed.${request.source.type}`,
          changes,
        },
        context: actor.context ?? {},
      },
      context,
    );
  }
}

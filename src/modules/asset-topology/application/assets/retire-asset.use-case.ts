import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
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
  AGENT_BINDING_QUERIES_PORT,
  AGENT_LIFECYCLE_CASCADE_PORT,
  type AgentBindingQueries,
  type AgentLifecycleCascadePort,
} from '@modules/agent-management/contracts';
import type { AssetStorePort } from './asset-store.port';
import { ASSET_STORE } from './asset-store.token';
import type { AssetPlacementStorePort } from '../placements/asset-placement-store.port';
import { ASSET_PLACEMENT_STORE } from '../placements/asset-placement-store.token';
import { AssetReferenceNotFoundError } from './asset-registration.use-case';
import { AssetRetirementConflictError } from './asset-retirement.errors';
import type { AssetActor } from './asset-registration.use-case';
import { ASSET_CLOCK, ASSET_ID_GENERATOR } from './asset-runtime.token';
import { NodeLifecycleOrchestrator } from '../lifecycle/node-lifecycle-orchestrator';
import {
  NODE_LIFECYCLE_OPERATION_PORT,
  type NodeLifecycleOperationPort,
} from '../lifecycle/node-lifecycle-operation.port';
import { runAssetLifecycleWithCascade } from '../lifecycle/asset-cascade-runner';
import { DomainError } from '../../domain/shared/domain-error';

/** Retires an unassigned Asset, cascading active Fleet Agent unlink when linked. */
@Injectable()
export class RetireAssetUseCase {
  constructor(
    @Inject(ASSET_STORE) private readonly assets: AssetStorePort,
    @Inject(ASSET_PLACEMENT_STORE)
    private readonly placements: AssetPlacementStorePort,
    @Inject(AGENT_BINDING_QUERIES_PORT)
    private readonly bindings: AgentBindingQueries,
    @Inject(OUTBOX_WRITER_PORT) private readonly outbox: OutboxWriterPort,
    @Inject(ASSET_CLOCK) private readonly now: () => Date = () => new Date(),
    @Inject(ASSET_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
    private readonly lifecycle: NodeLifecycleOrchestrator,
    @Optional()
    @Inject(UNIT_OF_WORK_PORT)
    private readonly unitOfWork?: UnitOfWorkPort,
    @Optional()
    @Inject(NODE_LIFECYCLE_OPERATION_PORT)
    private readonly operations?: NodeLifecycleOperationPort,
    @Optional()
    @Inject(AGENT_LIFECYCLE_CASCADE_PORT)
    private readonly cascade?: AgentLifecycleCascadePort,
  ) {}

  async execute(
    assetId: string,
    actor: AssetActor,
    options: {
      readonly idempotencyKey?: string;
      readonly operationId?: string;
    } = {},
  ): Promise<void> {
    const legacyExecute = () =>
      this.lifecycle.execute({
        nodeId: assetId,
        action: 'RETIRE',
        actor,
        ...options,
        beforeChange: (operation) => {
          if (operation.gate?.activeBinding)
            throw new AssetRetirementConflictError(
              'Asset has an active Agent binding',
            );
        },
        change: async (context, _operation, retryActor) => {
          await this.applyRetireInContext(assetId, retryActor, context);
        },
        isBusinessFailure: (error) =>
          error instanceof AssetReferenceNotFoundError ||
          error instanceof AssetRetirementConflictError ||
          error instanceof DomainError,
        recordAbort: async (context, operation, retryActor, safeCode) => {
          const occurredAt = this.now().toISOString();
          await this.outbox.append(
            {
              event_id: this.generateId(),
              event_type: AUDIT_FACT_EVENT_TYPE,
              event_version: AUDIT_FACT_EVENT_VERSION_V2,
              producer: 'asset-topology',
              occurred_at: occurredAt,
              resource: {
                type: 'asset-topology.node-lifecycle-operation',
                id: operation.operationId,
                sequence: 1,
              },
              payload: {
                actor: retryActor,
                action: 'asset_topology.node_lifecycle.aborted',
                changes: [{ field: 'outcome', after: safeCode }],
              },
              context: retryActor.context ?? {},
            },
            context,
          );
        },
      });

    await runAssetLifecycleWithCascade({
      assetId,
      action: 'RETIRE',
      actor,
      options,
      assets: this.assets,
      bindings: this.bindings,
      operations: this.operations,
      unitOfWork: this.unitOfWork,
      cascade: this.cascade,
      now: this.now,
      generateId: this.generateId,
      preValidate: async () => {
        const current = await this.assets.findById(assetId);
        if (!current) throw new AssetReferenceNotFoundError('Asset');
        if (current.lifecycleState === 'RETIRED') return 'ALREADY_DONE';
        current.retire();
        const placement = await this.placements.findActiveByAsset(assetId);
        if (placement) {
          throw new AssetRetirementConflictError(
            'Asset must be unmapped before retirement',
          );
        }
        return 'PROCEED';
      },
      executeFastPath: (context) =>
        this.applyRetireInContext(assetId, actor, context),
      onLegacyActiveBinding: () =>
        new AssetRetirementConflictError('Asset has an active Agent binding'),
      legacyExecute,
    });
  }

  private async applyRetireInContext(
    assetId: string,
    actor: AssetActor,
    context: UnitOfWorkContext,
  ): Promise<void> {
    const current = await this.assets.findById(assetId, context);
    if (!current) throw new AssetReferenceNotFoundError('Asset');
    if (current.lifecycleState === 'RETIRED') return;

    const retired = current.retire();
    const placement = await this.placements.findActiveByAsset(assetId, context);
    if (placement) {
      throw new AssetRetirementConflictError(
        'Asset must be unmapped before retirement',
      );
    }
    if (await this.bindings.hasActiveBindingForNode(assetId, context)) {
      throw new AssetRetirementConflictError(
        'Asset has an active Agent binding',
      );
    }

    const sequence = await this.assets.save(retired, context);
    const occurredAt = this.now().toISOString();
    const fact: AuditFactV2 = {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: 'asset-topology',
      occurred_at: occurredAt,
      resource: { type: 'asset-topology.asset', id: assetId, sequence },
      payload: {
        actor,
        action: 'asset_topology.asset.retired',
        changes: [
          {
            field: 'lifecycle_state',
            before: current.lifecycleState,
            after: retired.lifecycleState,
          },
        ],
      },
      context: actor.context ?? {},
    };
    await this.outbox.append(fact, context);
  }
}

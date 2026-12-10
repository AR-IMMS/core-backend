import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
  OUTBOX_WRITER_PORT,
  type AuditFactV2,
  type OutboxWriterPort,
} from '@platform/events';
import {
  AGENT_BINDING_QUERIES_PORT,
  type AgentBindingQueries,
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
import { DomainError } from '../../domain/shared/domain-error';

/** Restores a retired Asset while keeping its enrollment gate closed. */
@Injectable()
export class UnretireAssetUseCase {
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
  ) {}

  async execute(
    assetId: string,
    actor: AssetActor,
    options: {
      readonly idempotencyKey?: string;
      readonly operationId?: string;
    } = {},
  ): Promise<void> {
    const initial = await this.assets.findById(assetId);
    if (!initial) throw new AssetReferenceNotFoundError('Asset');
    if (initial.lifecycleState === 'ACTIVE') return;
    if (initial.lifecycleState !== 'RETIRED')
      throw new AssetRetirementConflictError(
        'Asset must be retired before it can be restored',
      );

    await this.lifecycle.execute({
      nodeId: assetId,
      action: 'UNRETIRE',
      actor,
      ...options,
      beforeChange: (operation) => {
        if (operation.gate?.activeBinding)
          throw new AssetRetirementConflictError(
            'Asset has an active Agent binding',
          );
      },
      change: async (context, _operation, retryActor) => {
        const current = await this.assets.findById(assetId, context);
        if (!current) throw new AssetReferenceNotFoundError('Asset');
        if (current.lifecycleState === 'ACTIVE') return;
        if (current.lifecycleState !== 'RETIRED')
          throw new AssetRetirementConflictError(
            'Asset must be retired before it can be restored',
          );
        if (await this.placements.findActiveByAsset(assetId, context))
          throw new AssetRetirementConflictError(
            'Asset must be unmapped before it can be restored',
          );
        if (await this.bindings.hasActiveBindingForNode(assetId, context))
          throw new AssetRetirementConflictError(
            'Asset has an active Agent binding',
          );

        const restored = current.unretire();
        const sequence = await this.assets.save(restored, context);
        const fact: AuditFactV2 = {
          event_id: this.generateId(),
          event_type: AUDIT_FACT_EVENT_TYPE,
          event_version: AUDIT_FACT_EVENT_VERSION_V2,
          producer: 'asset-topology',
          occurred_at: this.now().toISOString(),
          resource: { type: 'asset-topology.asset', id: assetId, sequence },
          payload: {
            actor: retryActor,
            action: 'asset_topology.asset.unretired',
            changes: [
              {
                field: 'lifecycle_state',
                before: current.lifecycleState,
                after: restored.lifecycleState,
              },
            ],
          },
          context: retryActor.context ?? {},
        };
        await this.outbox.append(fact, context);
      },
      resolveGateCompletionState: () => Promise.resolve('CLOSED'),
      isBusinessFailure: (error) =>
        error instanceof AssetReferenceNotFoundError ||
        error instanceof AssetRetirementConflictError ||
        error instanceof DomainError,
      recordAbort: async (context, operation, retryActor, safeCode) => {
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
  }
}

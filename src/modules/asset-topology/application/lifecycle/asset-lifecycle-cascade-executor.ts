import { Inject, Injectable } from '@nestjs/common';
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
  type AgentBindingQueries,
} from '@modules/agent-management/contracts';
import { DomainError } from '../../domain/shared/domain-error';
import { AssetPlacementPolicy } from '../../domain/placement/asset-placement-policy';
import { ActiveAssetPlacementNotFoundError } from '../placements/asset-placement-store.port';
import { ASSET_PLACEMENT_STORE } from '../placements/asset-placement-store.token';
import type { AssetPlacementStorePort } from '../placements/asset-placement-store.port';
import {
  AssetReferenceNotFoundError,
  type AssetActor,
} from '../assets/asset-registration.use-case';
import { AssetRetirementConflictError } from '../assets/asset-retirement.errors';
import { AssetPurgeConflictError } from '../assets/purge-asset.use-case';
import { ASSET_CLOCK, ASSET_ID_GENERATOR } from '../assets/asset-runtime.token';
import type { AssetPurgeStorePort } from '../assets/asset-store.port';
import { ASSET_STORE } from '../assets/asset-store.token';
import { QR_MAPPING_STORE } from '../qr/qr-mapping-store.token';
import type { QrMappingStorePort } from '../qr/qr-mapping-store.port';
import type {
  AssetLifecycleCascadeExecutorPort,
  CascadeAssetAction,
  CascadeGateSnapshot,
  CascadeOperationSnapshot,
} from '../../contracts/asset-lifecycle-cascade-executor.contract';
import {
  NODE_LIFECYCLE_OPERATION_PORT,
  type NodeLifecycleOperationPort,
} from './node-lifecycle-operation.port';
import { NodeLifecycleOperationNotFoundError } from './node-lifecycle.errors';

@Injectable()
export class AssetLifecycleCascadeExecutor implements AssetLifecycleCascadeExecutorPort {
  constructor(
    @Inject(ASSET_STORE) private readonly assets: AssetPurgeStorePort,
    @Inject(ASSET_PLACEMENT_STORE)
    private readonly placements: AssetPlacementStorePort,
    @Inject(AGENT_BINDING_QUERIES_PORT)
    private readonly bindings: AgentBindingQueries,
    @Inject(QR_MAPPING_STORE) private readonly qrMappings: QrMappingStorePort,
    @Inject(NODE_LIFECYCLE_OPERATION_PORT)
    private readonly operations: NodeLifecycleOperationPort,
    @Inject(UNIT_OF_WORK_PORT) private readonly unitOfWork: UnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT) private readonly outbox: OutboxWriterPort,
    @Inject(ASSET_CLOCK) private readonly now: () => Date = () => new Date(),
    @Inject(ASSET_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
  ) {}

  async loadOperation(
    operationId: string,
  ): Promise<CascadeOperationSnapshot | null> {
    const operation = await this.operations.findById(operationId);
    if (
      !operation ||
      (operation.action !== 'UNMAP' &&
        operation.action !== 'RETIRE' &&
        operation.action !== 'PURGE')
    ) {
      return null;
    }
    return {
      operationId: operation.operationId,
      nodeId: operation.nodeId,
      action: operation.action,
      stage: operation.stage,
      ...(operation.outcome ? { outcome: operation.outcome } : {}),
      ...(operation.rejectionCode
        ? { rejectionCode: operation.rejectionCode }
        : {}),
      ...(operation.completionGateState
        ? { completionGateState: operation.completionGateState }
        : {}),
      ...(operation.unlinkFinalized ? { unlinkFinalized: true } : {}),
      ...(operation.gate
        ? {
            gate: {
              nodeId: operation.gate.nodeId,
              operationId: operation.gate.operationId,
              version: operation.gate.version,
              previousState: operation.gate.previousState,
              activeBinding: operation.gate.activeBinding,
            },
          }
        : {}),
    };
  }

  recordGate(operationId: string, gate: CascadeGateSnapshot): Promise<void> {
    return this.operations.recordGate(operationId, gate, this.now());
  }

  async markUnlinkFinalized(operationId: string): Promise<void> {
    await this.operations.markUnlinkFinalized?.(operationId, this.now());
  }

  async markReconcileHold(
    operationId: string,
    safeError: string,
  ): Promise<void> {
    await this.operations.markReconcileHold?.(
      operationId,
      safeError,
      this.now(),
    );
  }

  markComplete(operationId: string): Promise<void> {
    return this.operations.markComplete(operationId, this.now());
  }

  async recordPreUnlinkAbort(input: {
    readonly operationId: string;
    readonly nodeId: string;
    readonly actorId: string;
    readonly requestId?: string;
    readonly safeCode: string;
    readonly completionGateState: 'OPEN' | 'CLOSED';
  }): Promise<void> {
    const actor: AssetActor = {
      type: 'user',
      id: input.actorId,
      ...(input.requestId ? { context: { request_id: input.requestId } } : {}),
    };
    await this.unitOfWork.run(async (context) => {
      const current = await this.operations.findById(input.operationId);
      if (
        !current ||
        current.stage === 'COMPLETE' ||
        current.stage === 'ABORT_PENDING_GATE_RESTORE'
      ) {
        return;
      }
      await this.appendAbortFact(
        context,
        input.operationId,
        actor,
        input.safeCode,
      );
      await this.operations.recordOutcome(
        {
          operationId: input.operationId,
          outcome: 'ABORT',
          safeError: input.safeCode,
          completionGateState: input.completionGateState,
          now: this.now(),
        },
        context,
      );
    });
  }

  applyAssetMutation(input: {
    readonly operationId: string;
    readonly nodeId: string;
    readonly action: CascadeAssetAction;
    readonly actorId: string;
    readonly requestId?: string;
  }): Promise<{
    readonly outcome: 'COMMIT' | 'ABORT';
    readonly completionGateState: 'OPEN' | 'CLOSED';
    readonly rejectionCode?: string;
  }> {
    const actor: AssetActor = {
      type: 'user',
      id: input.actorId,
      ...(input.requestId ? { context: { request_id: input.requestId } } : {}),
    };
    return this.unitOfWork.run(async (context) => {
      const operation = await this.operations.findById(input.operationId);
      if (!operation) throw new NodeLifecycleOperationNotFoundError();
      if (
        (operation.stage === 'COMMIT_PENDING_GATE_FINALIZE' ||
          operation.stage === 'ABORT_PENDING_GATE_RESTORE' ||
          operation.stage === 'COMPLETE') &&
        operation.outcome
      ) {
        return {
          outcome: operation.outcome,
          completionGateState: operation.completionGateState ?? 'CLOSED',
          ...(operation.rejectionCode
            ? { rejectionCode: operation.rejectionCode }
            : {}),
        };
      }

      try {
        await this.performMutation(
          input.operationId,
          input.nodeId,
          input.action,
          actor,
          context,
        );
        await this.operations.recordOutcome(
          {
            operationId: input.operationId,
            outcome: 'COMMIT',
            completionGateState: 'CLOSED',
            now: this.now(),
          },
          context,
        );
        return { outcome: 'COMMIT', completionGateState: 'CLOSED' };
      } catch (error) {
        const rejectionCode = classifyBusinessRejection(error);
        if (!rejectionCode) throw error;

        const asset = await this.assets.findById(input.nodeId, context);
        const placement = asset
          ? await this.placements.findActiveByAsset(input.nodeId, context)
          : null;
        const completionGateState: 'OPEN' | 'CLOSED' =
          asset?.lifecycleState === 'ACTIVE' && placement !== null
            ? 'OPEN'
            : 'CLOSED';

        await this.appendAbortFact(
          context,
          input.operationId,
          actor,
          rejectionCode,
        );
        await this.operations.recordOutcome(
          {
            operationId: input.operationId,
            outcome: 'ABORT',
            safeError: rejectionCode,
            completionGateState,
            now: this.now(),
          },
          context,
        );
        return {
          outcome: 'ABORT',
          completionGateState,
          rejectionCode,
        };
      }
    });
  }

  private async performMutation(
    operationId: string,
    assetId: string,
    action: CascadeAssetAction,
    actor: AssetActor,
    context: UnitOfWorkContext,
  ): Promise<void> {
    const asset = await this.assets.findById(assetId, context);
    if (!asset) throw new AssetReferenceNotFoundError('Asset');

    if (action === 'UNMAP') {
      AssetPlacementPolicy.assertAssetEligible(asset);
      const current = await this.placements.findActiveByAsset(assetId, context);
      if (!current) throw new ActiveAssetPlacementNotFoundError(assetId);
      const closed = AssetPlacementPolicy.unmap(current, [current], this.now());
      await this.placements.closeActive(assetId, closed.validTo!, context);
      const sequence = await this.assets.save(asset, context);
      await this.outbox.append(
        {
          event_id: this.generateId(),
          event_type: AUDIT_FACT_EVENT_TYPE,
          event_version: AUDIT_FACT_EVENT_VERSION_V2,
          producer: 'asset-topology',
          occurred_at: this.now().toISOString(),
          resource: { type: 'asset-topology.asset', id: assetId, sequence },
          payload: {
            actor,
            action: 'asset_topology.asset.unmapped',
            changes: [
              { field: 'rack_id', before: current.rackId },
              { field: 'u_position', before: current.uPosition.value },
            ],
          },
          context: actor.context ?? {},
        },
        context,
      );
      return;
    }

    if (action === 'RETIRE') {
      if (asset.lifecycleState === 'RETIRED') return;
      const retired = asset.retire();
      const placement = await this.placements.findActiveByAsset(
        assetId,
        context,
      );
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
      await this.outbox.append(
        {
          event_id: this.generateId(),
          event_type: AUDIT_FACT_EVENT_TYPE,
          event_version: AUDIT_FACT_EVENT_VERSION_V2,
          producer: 'asset-topology',
          occurred_at: this.now().toISOString(),
          resource: { type: 'asset-topology.asset', id: assetId, sequence },
          payload: {
            actor,
            action: 'asset_topology.asset.retired',
            changes: [
              {
                field: 'lifecycle_state',
                before: asset.lifecycleState,
                after: retired.lifecycleState,
              },
            ],
          },
          context: actor.context ?? {},
        },
        context,
      );
      return;
    }

    // PURGE
    if (asset.lifecycleState === 'MAINTENANCE') {
      throw new AssetPurgeConflictError(
        'ASSET_IN_MAINTENANCE',
        'Asset cannot be purged while it is in maintenance',
      );
    }
    if (await this.placements.findActiveByAsset(assetId, context)) {
      throw new AssetPurgeConflictError(
        'ASSET_HAS_ACTIVE_PLACEMENT',
        'Asset must be unmapped before it can be purged',
      );
    }
    if (await this.bindings.hasActiveBindingForNode(assetId, context)) {
      throw new AssetPurgeConflictError(
        'ASSET_HAS_ACTIVE_BINDING',
        'Asset must be unbound before it can be purged',
      );
    }
    if (await this.qrMappings.getActiveForTarget('asset', assetId, context)) {
      throw new AssetPurgeConflictError(
        'ASSET_HAS_ACTIVE_QR',
        'Asset active QR mapping must be deactivated before purge',
      );
    }
    const pending = await this.operations.findPending({
      nodeId: assetId,
      limit: 2,
    });
    if (pending.items.some((item) => item.operationId !== operationId)) {
      throw new AssetPurgeConflictError(
        'ASSET_HAS_PENDING_LIFECYCLE_OPERATION',
        'Asset cannot be purged while another lifecycle operation is pending',
      );
    }
    const sequence = await this.assets.purge(assetId, context);
    if (sequence === null) throw new AssetReferenceNotFoundError('Asset');
    await this.outbox.append(
      {
        event_id: this.generateId(),
        event_type: AUDIT_FACT_EVENT_TYPE,
        event_version: AUDIT_FACT_EVENT_VERSION_V2,
        producer: 'asset-topology',
        occurred_at: this.now().toISOString(),
        resource: { type: 'asset-topology.asset', id: assetId, sequence },
        payload: {
          actor,
          action: 'asset_topology.asset.purged',
          changes: [{ field: 'deleted', after: true }],
        },
        context: actor.context ?? {},
      },
      context,
    );
  }

  private async appendAbortFact(
    context: UnitOfWorkContext,
    operationId: string,
    actor: AssetActor,
    safeCode: string,
  ): Promise<void> {
    const fact: AuditFactV2 = {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: 'asset-topology',
      occurred_at: this.now().toISOString(),
      resource: {
        type: 'asset-topology.node-lifecycle-operation',
        id: operationId,
        sequence: 1,
      },
      payload: {
        actor,
        action: 'asset_topology.node_lifecycle.aborted',
        changes: [{ field: 'outcome', after: safeCode }],
      },
      context: actor.context ?? {},
    };
    await this.outbox.append(fact, context);
  }
}

function classifyBusinessRejection(error: unknown): string | null {
  if (error instanceof AssetReferenceNotFoundError) return 'ASSET_NOT_FOUND';
  if (error instanceof ActiveAssetPlacementNotFoundError) {
    return 'ACTIVE_PLACEMENT_NOT_FOUND';
  }
  if (error instanceof AssetRetirementConflictError) {
    return 'ASSET_RETIREMENT_CONFLICT';
  }
  if (error instanceof AssetPurgeConflictError) return error.code;
  if (error instanceof DomainError) return error.code;
  return null;
}

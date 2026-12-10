import { Inject, Injectable, Optional } from '@nestjs/common';
import { ASSET_CLOCK, ASSET_ID_GENERATOR } from './asset-runtime.token';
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
import type { AssetActor } from './asset-registration.use-case';
import { AssetReferenceNotFoundError } from './asset-registration.use-case';
import type { AssetPurgeStorePort } from './asset-store.port';
import { ASSET_STORE } from './asset-store.token';
import type { AssetPlacementStorePort } from '../placements/asset-placement-store.port';
import { ASSET_PLACEMENT_STORE } from '../placements/asset-placement-store.token';
import type { QrMappingStorePort } from '../qr/qr-mapping-store.port';
import { QR_MAPPING_STORE } from '../qr/qr-mapping-store.token';
import type { NodeLifecycleOperationPort } from '../lifecycle/node-lifecycle-operation.port';
import { NODE_LIFECYCLE_OPERATION_PORT } from '../lifecycle/node-lifecycle-operation.port';
import { runAssetLifecycleWithCascade } from '../lifecycle/asset-cascade-runner';
import { DomainError } from '../../domain/shared/domain-error';

export class AssetPurgeConflictError extends DomainError {
  constructor(code: string, message: string) {
    super(code, message);
    this.name = 'AssetPurgeConflictError';
  }
}

@Injectable()
export class PurgeAssetUseCase {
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
    @Inject(ASSET_CLOCK) private readonly now: () => Date,
    @Inject(ASSET_ID_GENERATOR)
    private readonly generateId: () => string,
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
    if (!this.cascade) {
      await this.unitOfWork.run((context) =>
        this.applyPurgeInContext(assetId, actor, context),
      );
      return;
    }

    await runAssetLifecycleWithCascade({
      assetId,
      action: 'PURGE',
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
        const asset = await this.assets.findById(assetId);
        if (!asset) throw new AssetReferenceNotFoundError('Asset');
        if (asset.lifecycleState === 'MAINTENANCE') {
          throw new AssetPurgeConflictError(
            'ASSET_IN_MAINTENANCE',
            'Asset cannot be purged while it is in maintenance',
          );
        }
        if (await this.placements.findActiveByAsset(assetId)) {
          throw new AssetPurgeConflictError(
            'ASSET_HAS_ACTIVE_PLACEMENT',
            'Asset must be unmapped before it can be purged',
          );
        }
        if (await this.qrMappings.getActiveForTarget('asset', assetId)) {
          throw new AssetPurgeConflictError(
            'ASSET_HAS_ACTIVE_QR',
            'Asset active QR mapping must be deactivated before purge',
          );
        }
        return 'PROCEED';
      },
      executeFastPath: (context) =>
        this.applyPurgeInContext(assetId, actor, context),
      onPendingOperation: () =>
        new AssetPurgeConflictError(
          'ASSET_HAS_PENDING_LIFECYCLE_OPERATION',
          'Asset cannot be purged while a lifecycle operation is pending',
        ),
      onLegacyActiveBinding: () =>
        new AssetPurgeConflictError(
          'ASSET_HAS_ACTIVE_BINDING',
          'Asset must be unbound before it can be purged',
        ),
    });
  }

  private async applyPurgeInContext(
    assetId: string,
    actor: AssetActor,
    context: UnitOfWorkContext,
  ): Promise<void> {
    const asset = await this.assets.findById(assetId, context);
    if (!asset) throw new AssetReferenceNotFoundError('Asset');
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
    if (
      (await this.operations.findPending({ nodeId: assetId, limit: 1 })).items
        .length > 0
    ) {
      throw new AssetPurgeConflictError(
        'ASSET_HAS_PENDING_LIFECYCLE_OPERATION',
        'Asset cannot be purged while a lifecycle operation is pending',
      );
    }

    const sequence = await this.assets.purge(assetId, context);
    if (sequence === null) throw new AssetReferenceNotFoundError('Asset');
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
        action: 'asset_topology.asset.purged',
        changes: [{ field: 'deleted', after: true }],
      },
      context: actor.context ?? {},
    };
    await this.outbox.append(fact, context);
  }
}

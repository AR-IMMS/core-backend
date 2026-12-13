import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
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

/** Restores a retired Asset to ACTIVE in a local MongoDB transaction. */
@Injectable()
export class UnretireAssetUseCase {
  constructor(
    @Inject(ASSET_STORE) private readonly assets: AssetStorePort,
    @Inject(ASSET_PLACEMENT_STORE)
    private readonly placements: AssetPlacementStorePort,
    @Inject(AGENT_BINDING_QUERIES_PORT)
    private readonly bindings: AgentBindingQueries,
    @Inject(UNIT_OF_WORK_PORT) private readonly unitOfWork: UnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT) private readonly outbox: OutboxWriterPort,
    @Inject(ASSET_CLOCK) private readonly now: () => Date = () => new Date(),
    @Inject(ASSET_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
  ) {}

  async execute(assetId: string, actor: AssetActor): Promise<void> {
    await this.unitOfWork.run(async (context) => {
      const current = await this.assets.findById(assetId, context);
      if (!current) throw new AssetReferenceNotFoundError('Asset');
      if (current.lifecycleState === 'ACTIVE') return;
      if (current.lifecycleState !== 'RETIRED') {
        throw new AssetRetirementConflictError(
          'Asset must be retired before it can be restored',
        );
      }
      if (await this.placements.findActiveByAsset(assetId, context)) {
        throw new AssetRetirementConflictError(
          'Asset must be unmapped before it can be restored',
        );
      }
      if (await this.bindings.hasActiveBindingForNode(assetId, context)) {
        throw new AssetRetirementConflictError(
          'Asset has an active Agent binding',
        );
      }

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
          actor,
          action: 'asset_topology.asset.unretired',
          changes: [
            {
              field: 'lifecycle_state',
              before: current.lifecycleState,
              after: restored.lifecycleState,
            },
          ],
        },
        context: actor.context ?? {},
      };
      await this.outbox.append(fact, context);
    });
  }
}

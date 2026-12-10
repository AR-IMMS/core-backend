import { createHash } from 'node:crypto';
import type { UnitOfWorkContext, UnitOfWorkPort } from '@platform/events';
import type {
  AgentBindingQueries,
  AgentLifecycleCascadePort,
  CascadeLifecycleAction,
} from '@modules/agent-management/contracts';
import type { AssetStorePort } from '../assets/asset-store.port';
import {
  AssetReferenceNotFoundError,
  type AssetActor,
} from '../assets/asset-registration.use-case';
import type { NodeLifecycleOperationPort } from './node-lifecycle-operation.port';
import {
  FleetCascadeUnlinkDisabledError,
  NodeLifecycleCascadeAcceptedError,
  NodeLifecycleConflictError,
  NodeLifecycleOperationNotFoundError,
  NodeLifecycleRejectedError,
} from './node-lifecycle.errors';
import { NodeLifecyclePendingError } from './node-lifecycle-orchestrator';

class FastPathAgentDetectedError extends Error {
  constructor() {
    super('Active agent detected during fast-path transaction');
    this.name = 'FastPathAgentDetectedError';
  }
}

export interface RunAssetLifecycleCascadeInput {
  readonly assetId: string;
  readonly action: CascadeLifecycleAction;
  readonly actor: AssetActor;
  readonly options: {
    readonly idempotencyKey?: string;
    readonly operationId?: string;
  };
  readonly assets: AssetStorePort;
  readonly bindings?: AgentBindingQueries;
  readonly operations?: NodeLifecycleOperationPort;
  readonly unitOfWork?: UnitOfWorkPort;
  readonly cascade?: AgentLifecycleCascadePort;
  readonly now: () => Date;
  readonly generateId: () => string;
  readonly preValidate: () => Promise<'PROCEED' | 'ALREADY_DONE'>;
  readonly executeFastPath: (context: UnitOfWorkContext) => Promise<void>;
  readonly onPendingOperation?: (pendingOperationId: string) => Error;
  readonly onLegacyActiveBinding: () => Error;
  readonly legacyExecute?: () => Promise<void>;
}

export async function runAssetLifecycleWithCascade(
  input: RunAssetLifecycleCascadeInput,
): Promise<void> {
  const {
    assetId,
    action,
    actor,
    options,
    assets,
    bindings,
    operations,
    unitOfWork,
    cascade,
    now,
    generateId,
  } = input;

  if (!operations || !unitOfWork || !cascade) {
    if (input.legacyExecute) {
      await input.legacyExecute();
      return;
    }
    throw new Error('Cascade dependencies are not configured');
  }

  // 1. Resume existing operation by operationId
  if (options.operationId) {
    const existing = await operations.findById(options.operationId);
    if (
      !existing ||
      existing.nodeId !== assetId ||
      existing.action !== action
    ) {
      throw new NodeLifecycleOperationNotFoundError();
    }
    if (existing.stage === 'COMPLETE') {
      if (existing.outcome === 'ABORT') {
        throw new NodeLifecycleRejectedError(
          existing.rejectionCode ?? 'ASSET_MUTATION_ABORTED',
        );
      }
      return;
    }
    if (existing.cascadeTarget) {
      if (!cascade.isCascadeUnlinkAvailable()) {
        throw new FleetCascadeUnlinkDisabledError();
      }
      await dispatchCascade({
        cascade,
        operationId: existing.operationId,
        nodeId: existing.nodeId,
        action,
        target: existing.cascadeTarget,
        actor,
      });
      return;
    }
    if (input.legacyExecute) {
      await input.legacyExecute();
      return;
    }
    throw new NodeLifecycleOperationNotFoundError();
  }

  // 2. Validate deterministic preconditions BEFORE journal or Fleet gate
  const precheck = await input.preValidate();
  if (precheck === 'ALREADY_DONE') return;

  const idempotencyHash = options.idempotencyKey
    ? sha256(`${action}\0${assetId}\0${options.idempotencyKey}`)
    : null;

  const pending = await operations.findPending({ nodeId: assetId, limit: 1 });
  if (pending.items.length > 0) {
    const first = pending.items[0];
    if (
      idempotencyHash &&
      first.idempotencyHash === idempotencyHash &&
      first.action === action &&
      first.actorId === actor.id &&
      first.cascadeTarget
    ) {
      if (!cascade.isCascadeUnlinkAvailable()) {
        throw new FleetCascadeUnlinkDisabledError();
      }
      await dispatchCascade({
        cascade,
        operationId: first.operationId,
        nodeId: first.nodeId,
        action,
        target: first.cascadeTarget,
        actor,
      });
      return;
    }
    throw input.onPendingOperation
      ? input.onPendingOperation(first.operationId)
      : new NodeLifecycleConflictError(first.operationId);
  }

  // 3. Branch Selection: Fast-Path (agentId == null) vs Cascade
  const asset = await assets.findById(assetId);
  if (!asset) throw new AssetReferenceNotFoundError('Asset');
  const activeBinding = bindings?.findActiveBindingForNode
    ? await bindings.findActiveBindingForNode(assetId)
    : null;
  const hasKnownActiveBinding =
    activeBinding !== null ||
    (bindings && !bindings.findActiveBindingForNode
      ? await unitOfWork.run((ctx) =>
          bindings.hasActiveBindingForNode(assetId, ctx),
        )
      : false);

  if (asset.agentId === null && !hasKnownActiveBinding) {
    try {
      await unitOfWork.run(async (context) => {
        const current = await assets.findById(assetId, context);
        if (!current) throw new AssetReferenceNotFoundError('Asset');
        const hasActiveInTx = bindings
          ? await bindings.hasActiveBindingForNode(assetId, context)
          : false;
        if (current.agentId !== null || hasActiveInTx) {
          throw new FastPathAgentDetectedError();
        }
        await input.executeFastPath(context);
      });
      return;
    } catch (error) {
      if (!(error instanceof FastPathAgentDetectedError)) {
        throw error;
      }
      // Concurrent enrollment raced Fast-Path: fall through into Branch 1 (Cascade).
    }
  }

  // 4. Branch 1: Active Agent Cascade
  const resolvedBinding = bindings?.findActiveBindingForNode
    ? await bindings.findActiveBindingForNode(assetId)
    : activeBinding;
  if (!resolvedBinding) {
    if (input.legacyExecute) {
      await input.legacyExecute();
      return;
    }
    throw new NodeLifecycleRejectedError(
      'AGENT_PROJECTION_DRIFT_RECONCILE_REQUIRED',
    );
  }
  if (resolvedBinding.source === 'legacy' || !resolvedBinding.fleetBindingId) {
    throw input.onLegacyActiveBinding();
  }
  if (!cascade.isCascadeUnlinkAvailable()) {
    throw new FleetCascadeUnlinkDisabledError();
  }

  const cascadeTarget = {
    bindingId: resolvedBinding.bindingId,
    invitationId: resolvedBinding.invitationId,
    installationId: resolvedBinding.installationId,
    fleetBindingId: resolvedBinding.fleetBindingId,
  };
  const fingerprint = sha256(`${actor.id}\0${action}\0${assetId}`);
  const begun = await operations.begin({
    operationId: generateId(),
    nodeId: assetId,
    action,
    actor,
    idempotencyHash,
    fingerprint,
    initialStage: 'PENDING_CASCADE',
    cascadeTarget,
    now: now(),
  });

  if (begun.operation.stage === 'COMPLETE') {
    if (begun.operation.outcome === 'ABORT') {
      throw new NodeLifecycleRejectedError(
        begun.operation.rejectionCode ?? 'ASSET_MUTATION_ABORTED',
      );
    }
    return;
  }

  await dispatchCascade({
    cascade,
    operationId: begun.operation.operationId,
    nodeId: assetId,
    action,
    target: begun.operation.cascadeTarget ?? cascadeTarget,
    actor,
  });
}

async function dispatchCascade(input: {
  readonly cascade: AgentLifecycleCascadePort;
  readonly operationId: string;
  readonly nodeId: string;
  readonly action: CascadeLifecycleAction;
  readonly target: {
    readonly bindingId: string;
    readonly invitationId: string;
    readonly installationId: string;
    readonly fleetBindingId: string;
  };
  readonly actor: AssetActor;
}): Promise<void> {
  const outcome = await input.cascade.executeCascade({
    operationId: input.operationId,
    nodeId: input.nodeId,
    action: input.action,
    target: input.target,
    actor: {
      actorId: input.actor.id,
      requestId: input.actor.context?.request_id ?? input.operationId,
    },
  });
  if (outcome.status === 'COMPLETED') return;
  if (outcome.status === 'ABORTED') {
    throw new NodeLifecycleRejectedError(outcome.rejectionCode);
  }
  if (outcome.stage === 'RECONCILE_HOLD') {
    throw new NodeLifecyclePendingError(outcome.operationId, outcome.stage);
  }
  throw new NodeLifecycleCascadeAcceptedError(
    outcome.operationId,
    outcome.stage,
  );
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

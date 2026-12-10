import { Inject, Injectable } from '@nestjs/common';
import * as restate from '@restatedev/restate-sdk';
import {
  RestateHandler,
  type RestateDefinitionProvider,
} from '@platform/orchestration';
import { UNIT_OF_WORK_PORT, type UnitOfWorkPort } from '@platform/events';
import {
  ASSET_LIFECYCLE_CASCADE_EXECUTOR_PORT,
  type AssetLifecycleCascadeExecutorPort,
  type CascadeGateSnapshot,
} from '@modules/asset-topology/contracts';
import {
  BINDING_PROJECTION_PORT,
  type BindingProjectionPort,
} from '../../application/binding/binding-projection.port';
import { PrepareAgentUnlinkUseCase } from '../../application/unlink/prepare-agent-unlink.use-case';
import { FinalizeAgentUnlinkUseCase } from '../../application/unlink/finalize-agent-unlink.use-case';
import {
  FleetConflictError,
  FleetNotFoundError,
} from '../../application/ports/fleet/fleet-errors';
import type { CascadeExecutionOutcome } from '../../contracts/agent-lifecycle-cascade.contract';
import {
  ASSET_LIFECYCLE_CASCADE_WORKFLOW_NAME,
  validCascadeWorkflowInput,
  type AssetLifecycleCascadeWorkflowInput,
} from './asset-lifecycle-cascade-workflow.types';
import {
  assertCloseResponse,
  assertCompletion,
  FLEET_LIFECYCLE_NAME,
  type CloseGateRequest,
  type FleetLifecycleContract,
} from './fleet-lifecycle.contract';

const LAST_OUTCOME = 'lastOutcome';

/**
 * Durable single-operationId coordinator for Asset lifecycle cascade
 * (unmap / retire / purge) when an active Fleet Agent is linked.
 *
 * Uses a private Restate Virtual Object keyed by `operationId` so automatic
 * Restate retries and manual operator retries reconcile forward cleanly.
 */
@Injectable()
@RestateHandler()
export class AssetLifecycleCascadeWorkflow implements RestateDefinitionProvider {
  constructor(
    private readonly prepare: PrepareAgentUnlinkUseCase,
    private readonly finalize: FinalizeAgentUnlinkUseCase,
    @Inject(BINDING_PROJECTION_PORT)
    private readonly bindings: BindingProjectionPort,
    @Inject(UNIT_OF_WORK_PORT)
    private readonly unitOfWork: UnitOfWorkPort,
    @Inject(ASSET_LIFECYCLE_CASCADE_EXECUTOR_PORT)
    private readonly executor: AssetLifecycleCascadeExecutorPort,
  ) {}

  getDefinition() {
    return restate.object({
      name: ASSET_LIFECYCLE_CASCADE_WORKFLOW_NAME,
      options: { ingressPrivate: true },
      handlers: {
        run: (
          ctx: restate.ObjectContext,
          input: AssetLifecycleCascadeWorkflowInput,
        ) => this.run(ctx, input),
        getStatus: (ctx: restate.ObjectSharedContext) => this.getStatus(ctx),
      },
    });
  }

  async getStatus(
    ctx: restate.ObjectSharedContext,
  ): Promise<CascadeExecutionOutcome | null> {
    return (await ctx.get<CascadeExecutionOutcome>(LAST_OUTCOME)) ?? null;
  }

  async run(
    ctx: restate.ObjectContext,
    input: AssetLifecycleCascadeWorkflowInput,
  ): Promise<CascadeExecutionOutcome> {
    if (!validCascadeWorkflowInput(input) || ctx.key !== input.operationId) {
      throw new restate.TerminalError('INVALID_CASCADE_REQUEST', {
        errorCode: 400,
      });
    }
    const operationId = ctx.key;

    const existing = await ctx.run('load-cascade-operation', () =>
      this.executor.loadOperation(operationId),
    );
    if (!existing || existing.nodeId !== input.nodeId) {
      throw new restate.TerminalError('CASCADE_OPERATION_NOT_FOUND', {
        errorCode: 404,
      });
    }
    if (existing.stage === 'COMPLETE') {
      const outcome: CascadeExecutionOutcome =
        existing.outcome === 'ABORT'
          ? {
              status: 'ABORTED',
              rejectionCode: existing.rejectionCode ?? 'ASSET_MUTATION_ABORTED',
            }
          : { status: 'COMPLETED' };
      ctx.set(LAST_OUTCOME, outcome);
      return outcome;
    }

    const fleet = ctx.serviceClient<FleetLifecycleContract>({
      name: FLEET_LIFECYCLE_NAME,
    });
    const gateRequest: CloseGateRequest = {
      schema_version: 2,
      node_id: input.nodeId,
      operation_id: operationId,
    };

    // 1. Acquire Fleet gate (or reuse persisted fence on retry/reconcile)
    let gate: CascadeGateSnapshot;
    if (existing.gate) {
      gate = existing.gate;
    } else {
      try {
        const result = await fleet.CloseEnrollmentGate(gateRequest);
        try {
          assertCloseResponse(result, gateRequest);
        } catch {
          return this.hold(ctx, operationId, 'INVALID_GATE_SNAPSHOT');
        }
        gate = {
          nodeId: result.node_id,
          operationId: result.operation_id,
          version: result.version,
          previousState: result.previous_state,
          activeBinding: result.active_binding
            ? {
                installationId: result.active_binding.installation_id,
                bindingId: result.active_binding.binding_id,
              }
            : null,
        };
        await ctx.run('record-cascade-gate', () =>
          this.executor.recordGate(operationId, gate),
        );
      } catch (error) {
        if (error instanceof restate.TerminalError) {
          return this.hold(ctx, operationId, 'GATE_ACQUISITION_UNCONFIRMED');
        }
        throw error;
      }
    }

    // 2. Validate Fleet gate snapshot vs expected target generation
    let skipTechnicalUnlink = existing.unlinkFinalized === true;
    if (!skipTechnicalUnlink) {
      if (gate.activeBinding === null) {
        const coreBinding = await ctx.run('check-core-binding-status', () =>
          this.unitOfWork.run((context) =>
            this.bindings.findByBindingId(input.target.bindingId, context),
          ),
        );
        if (coreBinding?.status === 'revoked') {
          skipTechnicalUnlink = true;
        } else {
          return this.hold(ctx, operationId, 'BINDING_STATE_DIVERGENCE');
        }
      } else if (
        gate.activeBinding.installationId !== input.target.installationId ||
        gate.activeBinding.bindingId !== input.target.fleetBindingId
      ) {
        // Different generation enrolled concurrently: abort cleanly BEFORE unlink.
        await ctx.run('record-pre-unlink-abort', () =>
          this.executor.recordPreUnlinkAbort({
            operationId,
            nodeId: input.nodeId,
            actorId: input.actorId,
            requestId: input.requestId,
            safeCode: 'BINDING_GENERATION_MISMATCH',
            completionGateState: gate.previousState,
          }),
        );
        const restored = await this.completeGate(
          ctx,
          gateRequest,
          gate.version,
          gate.previousState,
        );
        if (!restored) {
          return this.hold(ctx, operationId, 'GATE_ABORT_UNCONFIRMED');
        }
        await ctx.run('mark-cascade-aborted-complete', () =>
          this.executor.markComplete(operationId),
        );
        const aborted: CascadeExecutionOutcome = {
          status: 'ABORTED',
          rejectionCode: 'BINDING_GENERATION_MISMATCH',
        };
        ctx.set(LAST_OUTCOME, aborted);
        return aborted;
      }
    }

    // 3. Point of No Return: UnlinkInstallation on Fleet + Finalize Core binding + Clear Asset.agentId
    if (!skipTechnicalUnlink) {
      try {
        const unlinkResult = await fleet.UnlinkInstallation({
          ...gateRequest,
          agent_id: input.target.installationId,
          expected_binding_id: input.target.fleetBindingId,
          gate_version: gate.version,
        });
        try {
          assertCompletion(unlinkResult);
        } catch {
          return this.hold(ctx, operationId, 'INVALID_TECHNICAL_RESULT');
        }
      } catch (error) {
        if (error instanceof restate.TerminalError) {
          return this.hold(ctx, operationId, 'TECHNICAL_UNLINK_UNCONFIRMED');
        }
        await ctx.run('mark-reconcile-hold-unlink-retry', () =>
          this.executor.markReconcileHold(
            operationId,
            'FLEET_UNLINK_UNCERTAIN',
          ),
        );
        throw error;
      }

      const occurredAt = await ctx.run('cascade-unlink-time', () =>
        new Date().toISOString(),
      );
      const finalization = await ctx.run(
        'finalize-cascade-unlink',
        async () => {
          try {
            const prepared = await this.prepare.execute({
              bindingId: input.target.bindingId,
              nodeId: input.nodeId,
              operationId,
            });
            await this.finalize.execute({
              prepared,
              actor: { actorId: input.actorId, requestId: input.requestId },
              occurredAt: new Date(occurredAt),
            });
            await this.executor.markUnlinkFinalized(operationId);
            return { kind: 'ok' } as const;
          } catch (error) {
            if (
              error instanceof FleetConflictError ||
              error instanceof FleetNotFoundError
            ) {
              return {
                kind: 'conflict',
                code: 'BUSINESS_FINALIZATION_CONFLICT',
              } as const;
            }
            throw error;
          }
        },
      );
      if (finalization.kind === 'conflict') {
        return this.hold(ctx, operationId, finalization.code);
      }
    }

    // 4. Apply Core Asset mutation (Tx 2 — idempotent)
    const mutation = await ctx.run('apply-cascaded-asset-mutation', () =>
      this.executor.applyAssetMutation({
        operationId,
        nodeId: input.nodeId,
        action: input.action,
        actorId: input.actorId,
        requestId: input.requestId,
      }),
    );

    // 5. Complete Enrollment Gate & Close Journal
    const completed = await this.completeGate(
      ctx,
      gateRequest,
      gate.version,
      mutation.completionGateState,
    );
    if (!completed) {
      return this.hold(ctx, operationId, 'GATE_COMPLETION_UNCONFIRMED');
    }

    await ctx.run('mark-cascade-complete', () =>
      this.executor.markComplete(operationId),
    );
    const outcome: CascadeExecutionOutcome =
      mutation.outcome === 'COMMIT'
        ? { status: 'COMPLETED' }
        : {
            status: 'ABORTED',
            rejectionCode: mutation.rejectionCode ?? 'ASSET_MUTATION_ABORTED',
          };
    ctx.set(LAST_OUTCOME, outcome);
    return outcome;
  }

  private async hold(
    ctx: restate.ObjectContext,
    operationId: string,
    safeError: string,
  ): Promise<CascadeExecutionOutcome> {
    await ctx.run(`hold-${safeError}`, () =>
      this.executor.markReconcileHold(operationId, safeError),
    );
    const pending: CascadeExecutionOutcome = {
      status: 'PENDING',
      operationId,
      stage: 'RECONCILE_HOLD',
    };
    ctx.set(LAST_OUTCOME, pending);
    return pending;
  }

  private async completeGate(
    ctx: restate.ObjectContext,
    gateRequest: CloseGateRequest,
    version: number,
    state: 'OPEN' | 'CLOSED',
  ): Promise<boolean> {
    const fleet = ctx.serviceClient<FleetLifecycleContract>({
      name: FLEET_LIFECYCLE_NAME,
    });
    try {
      const result = await fleet.CompleteEnrollmentGate({
        ...gateRequest,
        version,
        state,
      });
      try {
        assertCompletion(result);
      } catch {
        return false;
      }
      return true;
    } catch (error) {
      if (error instanceof restate.TerminalError) return false;
      throw error;
    }
  }
}

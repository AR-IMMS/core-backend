import { Inject, Injectable } from '@nestjs/common';
import * as restate from '@restatedev/restate-sdk';
import {
  RestateHandler,
  type RestateDefinitionProvider,
} from '@platform/orchestration';
import { PrepareAgentUnlinkUseCase } from '../../application/unlink/prepare-agent-unlink.use-case';
import { FinalizeAgentUnlinkUseCase } from '../../application/unlink/finalize-agent-unlink.use-case';
import {
  FleetConflictError,
  FleetNotFoundError,
} from '../../application/ports/fleet/fleet-errors';
import {
  NODE_ELIGIBILITY_PORT,
  type NodeEligibilityPort,
} from '../../application/ports/node-eligibility.port';
import {
  AGENT_UNLINK_WORKFLOW_NAME,
  unlinkOperationId,
  validUnlinkInput,
  type AgentUnlinkWorkflowInput,
  type AgentUnlinkWorkflowStatus,
  type UnlinkStage,
} from './agent-unlink-workflow.types';
import {
  assertCloseResponse,
  assertCompletion,
  FLEET_LIFECYCLE_NAME,
  type CloseGateRequest,
  type CloseGateResponse,
  type FleetLifecycleContract,
} from './fleet-lifecycle.contract';
import {
  TERMINAL_UNLINK_OUTCOME_PORT,
  type TerminalUnlinkOutcomePort,
} from '../../application/operations/terminal-unlink-outcome.port';
import { completionState, matchesGateTarget } from './unlink-workflow-policy';

const STATUS = 'status';

/** Native durable coordinator. Core and Fleet retain their own business rules. */
@Injectable()
@RestateHandler()
export class AgentUnlinkWorkflow implements RestateDefinitionProvider {
  constructor(
    private readonly prepare: PrepareAgentUnlinkUseCase,
    private readonly finalize: FinalizeAgentUnlinkUseCase,
    @Inject(NODE_ELIGIBILITY_PORT) private readonly nodes: NodeEligibilityPort,
    @Inject(TERMINAL_UNLINK_OUTCOME_PORT)
    private readonly outcomes: TerminalUnlinkOutcomePort,
  ) {}

  /** Register only a private native definition, without external side effects. */
  getDefinition() {
    return restate.workflow({
      name: AGENT_UNLINK_WORKFLOW_NAME,
      options: { ingressPrivate: true },
      handlers: {
        run: (ctx: restate.WorkflowContext, input: AgentUnlinkWorkflowInput) =>
          this.run(ctx, input),
        getStatus: (ctx: restate.WorkflowSharedContext) => this.getStatus(ctx),
      },
    });
  }

  /** Read execution progress; null means no retained state. */
  async getStatus(
    ctx: restate.WorkflowSharedContext,
  ): Promise<AgentUnlinkWorkflowStatus | null> {
    return (await ctx.get<AgentUnlinkWorkflowStatus>(STATUS)) ?? null;
  }

  /** Execute one binding-scoped operation; never compensate a dispatched revoke. */
  async run(
    ctx: restate.WorkflowContext,
    input: AgentUnlinkWorkflowInput,
  ): Promise<AgentUnlinkWorkflowStatus> {
    if (
      !validUnlinkInput(input) ||
      ctx.key !== unlinkOperationId(input.bindingId)
    ) {
      throw new restate.TerminalError('INVALID_UNLINK_REQUEST', {
        errorCode: 400,
      });
    }
    const operationId = ctx.key;
    const retained = await ctx.run(
      'find-retained-terminal-unlink-outcome',
      () => this.outcomes.find(operationId),
    );
    if (retained) {
      if (
        retained.bindingId !== input.bindingId ||
        retained.nodeId !== input.nodeId
      )
        throw new restate.TerminalError('OPERATION_TARGET_MISMATCH', {
          errorCode: 409,
        });
      ctx.set(STATUS, retained);
      return retained;
    }
    const startedAt = await ctx.run('start-time', () =>
      new Date().toISOString(),
    );
    let status: AgentUnlinkWorkflowStatus = {
      operationId,
      bindingId: input.bindingId,
      nodeId: input.nodeId,
      stage: 'PREPARING',
      startedAt,
      updatedAt: startedAt,
      failureCode: null,
    };
    ctx.set(STATUS, status);
    const advance = async (
      stage: UnlinkStage,
      failureCode: string | null = null,
      revokedAt?: string,
    ) => {
      const updatedAt = await ctx.run(`time-${stage}`, () =>
        new Date().toISOString(),
      );
      status = {
        ...status,
        stage,
        updatedAt,
        failureCode,
        ...(revokedAt ? { revokedAt } : {}),
      };
      if (
        stage === 'COMPLETED' ||
        stage === 'REJECTED' ||
        stage === 'RECONCILIATION_REQUIRED'
      ) {
        const terminal = { ...status, stage };
        await ctx.run('persist-terminal-unlink-outcome', async () => {
          await this.outcomes.record(terminal);
          return true;
        });
      }
      ctx.set(STATUS, status);
      return status;
    };

    // Known local business failures are recorded as data within the durable step.
    // Unknown errors escape to Restate's retry machinery.
    const preparation = await ctx.run('prepare-business-target', async () => {
      try {
        const target = await this.prepare.execute({
          bindingId: input.bindingId,
          nodeId: input.nodeId,
          operationId,
        });
        return { kind: 'prepared', target } as const;
      } catch (error) {
        if (error instanceof FleetNotFoundError) {
          return { kind: 'rejected', code: 'BINDING_NOT_FOUND' } as const;
        }
        if (error instanceof FleetConflictError) {
          return {
            kind: 'rejected',
            code: 'BUSINESS_TARGET_CONFLICT',
          } as const;
        }
        throw error;
      }
    });
    if (preparation.kind === 'rejected') {
      return advance('REJECTED', preparation.code);
    }
    const prepared = preparation.target;
    // If the journal expired after a successful Core commit, its records alone
    // cannot prove that Fleet released the gate. Do not start a fresh mutation.
    if (prepared.alreadyFinalized) {
      return advance('RECONCILIATION_REQUIRED', 'HISTORICAL_FINALIZATION');
    }

    const request: CloseGateRequest = {
      schema_version: 1,
      node_id: prepared.target.nodeId,
      operation_id: operationId,
    };
    const fleet = ctx.serviceClient<FleetLifecycleContract>({
      name: FLEET_LIFECYCLE_NAME,
    });
    await advance('ACQUIRING_GATE');
    let gate: CloseGateResponse;
    try {
      const result = await fleet.CloseEnrollmentGate(request);
      try {
        assertCloseResponse(result, request);
      } catch {
        return advance('RECONCILIATION_REQUIRED', 'INVALID_GATE_SNAPSHOT');
      }
      gate = result;
    } catch (error) {
      // Fleet may return a terminal conflict after acquiring a malformed snapshot.
      if (error instanceof restate.TerminalError) {
        return advance(
          'RECONCILIATION_REQUIRED',
          'GATE_ACQUISITION_UNCONFIRMED',
        );
      }
      throw error;
    }
    await advance('VALIDATING_TARGET');

    // The completion target is journaled once, then the same exact fence and
    // state are used on every retry of the native RPC.
    const complete = async () => {
      const state = await ctx.run('resolve-gate-completion', async () =>
        completionState(gate, await this.nodes.getEligibility(input.nodeId)),
      );
      try {
        const result = await fleet.CompleteEnrollmentGate({
          ...request,
          version: gate.version,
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
    };
    if (!matchesGateTarget(gate, prepared.target)) {
      await advance('ABORTING');
      return (await complete())
        ? advance('REJECTED', 'TECHNICAL_TARGET_MISMATCH')
        : advance('RECONCILIATION_REQUIRED', 'GATE_ABORT_UNCONFIRMED');
    }

    await advance('UNLINKING');
    // Point of no return: never release the gate on an uncertain revoke result.
    try {
      const result = await fleet.UnlinkInstallation({
        ...request,
        agent_id: prepared.target.installationId,
        expected_binding_id: prepared.target.fleetBindingId,
        gate_version: gate.version,
      });
      try {
        assertCompletion(result);
      } catch {
        return advance('RECONCILIATION_REQUIRED', 'INVALID_TECHNICAL_RESULT');
      }
    } catch (error) {
      if (error instanceof restate.TerminalError) {
        return advance(
          'RECONCILIATION_REQUIRED',
          'TECHNICAL_UNLINK_UNCONFIRMED',
        );
      }
      throw error;
    }

    await advance('FINALIZING');
    const occurredAt = await ctx.run('revocation-time', () =>
      new Date().toISOString(),
    );
    const finalization = await ctx.run('finalize-business-unlink', async () => {
      try {
        const result = await this.finalize.execute({
          prepared,
          actor: { actorId: input.actorId, requestId: input.requestId },
          occurredAt: new Date(occurredAt),
        });
        // Serialize Date explicitly; Restate's JSON serde does not revive it.
        return {
          kind: 'finalized',
          revokedAt: result.revokedAt.toISOString(),
        } as const;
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
    });
    if (finalization.kind === 'conflict') {
      return advance('RECONCILIATION_REQUIRED', finalization.code);
    }
    await advance('COMPLETING_GATE', null, finalization.revokedAt);
    return (await complete())
      ? advance('COMPLETED')
      : advance('RECONCILIATION_REQUIRED', 'GATE_COMPLETION_UNCONFIRMED');
  }
}

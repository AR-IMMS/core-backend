import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as restate from '@restatedev/restate-sdk';
import {
  RestateHandler,
  type RestateDefinitionProvider,
} from '@platform/orchestration';
import type { FleetOperationView } from '../../application/operations/fleet-operation.port';
import {
  AGENT_UNLINK_WORKFLOW_NAME,
  unlinkOperationId,
  validUnlinkInput,
  type AgentUnlinkWorkflowContract,
  type AgentUnlinkWorkflowStatus,
} from './agent-unlink-workflow.types';
import {
  TERMINAL_UNLINK_OUTCOME_PORT,
  type TerminalUnlinkOutcomePort,
} from '../../application/operations/terminal-unlink-outcome.port';
import { verifySubmission } from './operation-submission-auth';
export const FLEET_OPERATION_SUBMISSION_NAME = 'FleetOperationSubmission';
export type FleetOperationSubmissionContract = {
  submit(
    ctx: restate.ObjectContext,
    input: unknown,
  ): Promise<FleetOperationView>;
  status(
    ctx: restate.ObjectContext,
    input: unknown,
  ): Promise<FleetOperationView | null>;
};
interface Receipt {
  operationId: string;
  bindingId: string;
  nodeId: string;
  requestedAt: string;
  invocationId?: string;
}
const RECEIPT = 'receipt';
/** Serializes only submissions for one binding; the Workflow retains execution progress. */
@RestateHandler()
@Injectable()
export class FleetOperationSubmissionService implements RestateDefinitionProvider {
  constructor(
    private readonly config: ConfigService,
    @Inject(TERMINAL_UNLINK_OUTCOME_PORT)
    private readonly outcomes: TerminalUnlinkOutcomePort,
  ) {}
  getDefinition() {
    return restate.object({
      name: FLEET_OPERATION_SUBMISSION_NAME,
      handlers: {
        submit: (ctx: restate.ObjectContext, input: unknown) =>
          this.submit(ctx, input),
        status: (ctx: restate.ObjectContext, input: unknown) =>
          this.status(ctx, input),
      },
    });
  }
  async submit(
    ctx: restate.ObjectContext,
    input: unknown,
  ): Promise<FleetOperationView> {
    const message = await this.authenticate(ctx, input, 'submit');
    if (
      !(await ctx.run(
        'check-unlink-api-enabled',
        () => this.config.get<boolean>('FLEET_UNLINK_API_ENABLED') === true,
      ))
    )
      throw new restate.TerminalError('UNLINK_API_DISABLED', {
        errorCode: 503,
      });
    if (
      message.action !== 'submit' ||
      unlinkOperationId(message.bindingId) !== ctx.key
    )
      throw new restate.TerminalError('INVALID_OPERATION_TARGET', {
        errorCode: 400,
      });
    const workflowInput = {
      bindingId: message.bindingId,
      nodeId: message.nodeId,
      actorId: message.actor.actorId,
      requestId: message.actor.requestId,
    };
    if (!validUnlinkInput(workflowInput))
      throw new restate.TerminalError('INVALID_OPERATION_TARGET', {
        errorCode: 400,
      });
    const receipt = await ctx.get<Receipt>(RECEIPT);
    if (receipt) {
      if (
        receipt.bindingId !== message.bindingId ||
        receipt.nodeId !== message.nodeId
      )
        throw new restate.TerminalError('OPERATION_TARGET_MISMATCH', {
          errorCode: 409,
        });
      return this.read(ctx, receipt);
    }
    const terminal = await ctx.run('read-terminal-unlink-outcome', () =>
      this.outcomes.find(ctx.key),
    );
    if (terminal) {
      if (
        terminal.bindingId !== message.bindingId ||
        terminal.nodeId !== message.nodeId
      )
        throw new restate.TerminalError('OPERATION_TARGET_MISMATCH', {
          errorCode: 409,
        });
      return mapStage(terminal, terminal.startedAt);
    }
    // D01 invocations may predate the submission bridge. Do not resubmit a retained workflow.
    const old = await ctx
      .workflowClient<AgentUnlinkWorkflowContract>(
        { name: AGENT_UNLINK_WORKFLOW_NAME },
        ctx.key,
      )
      .getStatus();
    if (old) {
      if (
        old.bindingId !== message.bindingId ||
        old.nodeId !== message.nodeId ||
        old.operationId !== ctx.key
      )
        throw new restate.TerminalError('OPERATION_TARGET_MISMATCH', {
          errorCode: 409,
        });
      ctx.set(RECEIPT, {
        operationId: old.operationId,
        bindingId: old.bindingId,
        nodeId: old.nodeId,
        requestedAt: old.startedAt,
      });
      await this.retainTerminal(ctx, old);
      return mapStage(old, old.startedAt);
    }
    const requestedAt = await ctx.run('submission-time', () =>
      new Date().toISOString(),
    );
    const handle = ctx
      .workflowSendClient<AgentUnlinkWorkflowContract>(
        { name: AGENT_UNLINK_WORKFLOW_NAME },
        ctx.key,
      )
      .run(workflowInput);
    const created: Receipt = {
      operationId: ctx.key,
      bindingId: message.bindingId,
      nodeId: message.nodeId,
      requestedAt,
      invocationId: await handle.invocationId,
    };
    ctx.set(RECEIPT, created);
    return accepted(created);
  }
  async status(
    ctx: restate.ObjectContext,
    input: unknown,
  ): Promise<FleetOperationView | null> {
    await this.authenticate(ctx, input, 'status');
    const receipt = await ctx.get<Receipt>(RECEIPT);
    if (receipt) return this.read(ctx, receipt);
    const terminal = await ctx.run('read-terminal-unlink-outcome', () =>
      this.outcomes.find(ctx.key),
    );
    if (terminal) return mapStage(terminal, terminal.startedAt);
    const existing = await ctx
      .workflowClient<AgentUnlinkWorkflowContract>(
        { name: AGENT_UNLINK_WORKFLOW_NAME },
        ctx.key,
      )
      .getStatus();
    if (!existing) return null;
    if (
      existing.operationId !== ctx.key ||
      unlinkOperationId(existing.bindingId) !== ctx.key
    )
      throw new restate.TerminalError('OPERATION_TARGET_MISMATCH', {
        errorCode: 409,
      });
    ctx.set(RECEIPT, {
      operationId: existing.operationId,
      bindingId: existing.bindingId,
      nodeId: existing.nodeId,
      requestedAt: existing.startedAt,
    });
    await this.retainTerminal(ctx, existing);
    return mapStage(existing, existing.startedAt);
  }
  private async retainTerminal(
    ctx: restate.ObjectContext,
    state: AgentUnlinkWorkflowStatus,
  ): Promise<void> {
    const stage = state.stage;
    if (
      stage === 'COMPLETED' ||
      stage === 'REJECTED' ||
      stage === 'RECONCILIATION_REQUIRED'
    ) {
      await ctx.run('retain-terminal-unlink-outcome', async () => {
        await this.outcomes.record({ ...state, stage });
        return true;
      });
    }
  }
  private async authenticate(
    ctx: restate.ObjectContext,
    input: unknown,
    action: 'submit' | 'status',
  ) {
    const message = await ctx.run('authenticate-operation', () =>
      verifySubmission(
        input,
        this.config.get<string>('FLEET_OPERATION_SUBMISSION_KEY'),
        ctx.key,
        action,
        Date.now(),
      ),
    );
    if (!message)
      throw new restate.TerminalError('INVALID_OPERATION_CALLER', {
        errorCode: 403,
      });
    return message;
  }
  private async read(
    ctx: restate.ObjectContext,
    receipt: Receipt,
  ): Promise<FleetOperationView> {
    const terminal = await ctx.run('read-terminal-unlink-outcome', () =>
      this.outcomes.find(ctx.key),
    );
    if (terminal) {
      if (
        terminal.operationId !== receipt.operationId ||
        terminal.bindingId !== receipt.bindingId ||
        terminal.nodeId !== receipt.nodeId
      )
        throw new restate.TerminalError('OPERATION_TARGET_MISMATCH', {
          errorCode: 409,
        });
      return mapStage(terminal, receipt.requestedAt);
    }
    const state = await ctx
      .workflowClient<AgentUnlinkWorkflowContract>(
        { name: AGENT_UNLINK_WORKFLOW_NAME },
        ctx.key,
      )
      .getStatus();
    if (state) {
      if (
        state.operationId !== receipt.operationId ||
        state.bindingId !== receipt.bindingId ||
        state.nodeId !== receipt.nodeId
      )
        throw new restate.TerminalError('OPERATION_TARGET_MISMATCH', {
          errorCode: 409,
        });
      await this.retainTerminal(ctx, state);
      return mapStage(state, receipt.requestedAt);
    }
    // Missing retained workflow state after a bounded startup window is uncertain, never COMPLETED.
    const now = await ctx.run('status-time', () => Date.now());
    return now - Date.parse(receipt.requestedAt) > 60_000
      ? {
          ...accepted(receipt),
          status: 'REQUIRES_ATTENTION',
          failureCode: 'WORKFLOW_STATE_UNAVAILABLE',
        }
      : accepted(receipt);
  }
}
function accepted(receipt: Receipt): FleetOperationView {
  return {
    operationId: receipt.operationId,
    bindingId: receipt.bindingId,
    nodeId: receipt.nodeId,
    requestedAt: receipt.requestedAt,
    status: 'ACCEPTED',
    completedAt: null,
    failureCode: null,
  };
}
export function mapStage(
  state: AgentUnlinkWorkflowStatus,
  requestedAt: string,
): FleetOperationView {
  const status =
    state.stage === 'COMPLETED'
      ? 'COMPLETED'
      : state.stage === 'REJECTED'
        ? 'REJECTED'
        : state.stage === 'RECONCILIATION_REQUIRED'
          ? 'REQUIRES_ATTENTION'
          : 'RUNNING';
  return {
    operationId: state.operationId,
    bindingId: state.bindingId,
    nodeId: state.nodeId,
    requestedAt,
    status,
    completedAt:
      status === 'COMPLETED' || status === 'REJECTED' ? state.updatedAt : null,
    failureCode: state.failureCode,
  };
}

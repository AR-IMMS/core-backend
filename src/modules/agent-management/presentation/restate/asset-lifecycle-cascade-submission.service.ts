import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as restate from '@restatedev/restate-sdk';
import {
  RestateHandler,
  type RestateDefinitionProvider,
} from '@platform/orchestration';
import type { CascadeExecutionOutcome } from '../../contracts/agent-lifecycle-cascade.contract';
import {
  ASSET_LIFECYCLE_CASCADE_WORKFLOW_NAME,
  validCascadeWorkflowInput,
  type AssetLifecycleCascadeWorkflowContract,
} from './asset-lifecycle-cascade-workflow.types';
import { verifyCascadeSubmission } from './cascade-submission-auth';

export const ASSET_LIFECYCLE_CASCADE_SUBMISSION_NAME =
  'AssetLifecycleCascadeSubmission';

export type AssetLifecycleCascadeSubmissionContract = {
  submit(
    ctx: restate.ObjectContext,
    input: unknown,
  ): Promise<CascadeExecutionOutcome>;
  status(
    ctx: restate.ObjectContext,
    input: unknown,
  ): Promise<CascadeExecutionOutcome | null>;
};

@RestateHandler()
@Injectable()
export class AssetLifecycleCascadeSubmissionService implements RestateDefinitionProvider {
  constructor(private readonly config: ConfigService) {}

  getDefinition() {
    return restate.object({
      name: ASSET_LIFECYCLE_CASCADE_SUBMISSION_NAME,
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
  ): Promise<CascadeExecutionOutcome> {
    const message = await this.authenticate(ctx, input, 'submit');
    if (
      !(await ctx.run(
        'check-cascade-unlink-enabled',
        () => this.config.get<boolean>('FLEET_UNLINK_API_ENABLED') === true,
      ))
    ) {
      throw new restate.TerminalError('UNLINK_API_DISABLED', {
        errorCode: 503,
      });
    }
    if (message.action !== 'submit') {
      throw new restate.TerminalError('INVALID_OPERATION_TARGET', {
        errorCode: 400,
      });
    }
    const workflowInput = {
      operationId: ctx.key,
      nodeId: message.nodeId,
      action: message.lifecycleAction,
      target: message.target,
      actorId: message.actor.actorId,
      requestId: message.actor.requestId,
    };
    if (!validCascadeWorkflowInput(workflowInput)) {
      throw new restate.TerminalError('INVALID_OPERATION_TARGET', {
        errorCode: 400,
      });
    }
    return ctx
      .objectClient<AssetLifecycleCascadeWorkflowContract>(
        { name: ASSET_LIFECYCLE_CASCADE_WORKFLOW_NAME },
        ctx.key,
      )
      .run(workflowInput);
  }

  async status(
    ctx: restate.ObjectContext,
    input: unknown,
  ): Promise<CascadeExecutionOutcome | null> {
    await this.authenticate(ctx, input, 'status');
    return ctx
      .objectClient<AssetLifecycleCascadeWorkflowContract>(
        { name: ASSET_LIFECYCLE_CASCADE_WORKFLOW_NAME },
        ctx.key,
      )
      .getStatus();
  }

  private async authenticate(
    ctx: restate.ObjectContext,
    input: unknown,
    action: 'submit' | 'status',
  ) {
    const message = await ctx.run('authenticate-cascade-operation', () =>
      verifyCascadeSubmission(
        input,
        this.config.get<string>('FLEET_OPERATION_SUBMISSION_KEY'),
        ctx.key,
        action,
        Date.now(),
      ),
    );
    if (!message) {
      throw new restate.TerminalError('INVALID_OPERATION_CALLER', {
        errorCode: 403,
      });
    }
    return message;
  }
}

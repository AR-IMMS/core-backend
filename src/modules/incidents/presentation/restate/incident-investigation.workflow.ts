import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as restate from '@restatedev/restate-sdk';
import {
  RestateHandler,
  type RestateDefinitionProvider,
} from '@platform/orchestration';
import { IncidentLifecycleUseCases } from '../../application/incident-lifecycle.use-cases';
import { InvestigationContextBuilder } from '../../application/investigation-context.builder';
import {
  SRE_AGENT_DISPATCH_PORT,
  SreAgentDispatchTerminalError,
  type SreAgentDispatchPort,
} from '../../application/investigation-dispatch.port';
import { INCIDENT_INVESTIGATION_WORKFLOW_NAME } from './investigation-submission-auth';

export interface IncidentInvestigationWorkflowInput {
  readonly investigationId: string;
  readonly incidentId: string;
}

export interface IncidentInvestigationWorkflowOutcome {
  readonly status: 'COMPLETED' | 'SKIPPED' | 'FAILED' | 'TIMED_OUT';
  readonly failureCode?: string;
}

export type IncidentInvestigationWorkflowContract = {
  run(
    ctx: restate.WorkflowContext,
    input: IncidentInvestigationWorkflowInput,
  ): Promise<IncidentInvestigationWorkflowOutcome>;
  reportReceived(ctx: restate.WorkflowSharedContext): Promise<void>;
  getStatus(
    ctx: restate.WorkflowSharedContext,
  ): Promise<IncidentInvestigationWorkflowOutcome | null>;
};

const OUTCOME_KEY = 'outcome';
const REPORT_PROMISE = 'report';

/** Private Restate durable workflow coordinating READ_ONLY AI SRE investigations. */
@RestateHandler()
@Injectable()
export class IncidentInvestigationWorkflow implements RestateDefinitionProvider {
  constructor(
    private readonly lifecycle: IncidentLifecycleUseCases,
    private readonly contextBuilder: InvestigationContextBuilder,
    @Inject(SRE_AGENT_DISPATCH_PORT)
    private readonly dispatcher: SreAgentDispatchPort,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  getDefinition() {
    return restate.workflow({
      name: INCIDENT_INVESTIGATION_WORKFLOW_NAME,
      options: { ingressPrivate: true },
      handlers: {
        run: (
          ctx: restate.WorkflowContext,
          input: IncidentInvestigationWorkflowInput,
        ) => this.run(ctx, input),
        reportReceived: (ctx: restate.WorkflowSharedContext) =>
          this.reportReceived(ctx),
        getStatus: (ctx: restate.WorkflowSharedContext) => this.getStatus(ctx),
      },
    });
  }

  async run(
    ctx: restate.WorkflowContext,
    input: IncidentInvestigationWorkflowInput,
  ): Promise<IncidentInvestigationWorkflowOutcome> {
    const startResult = await ctx.run('mark-investigating', () =>
      this.lifecycle.startInvestigationRun(
        input.incidentId,
        input.investigationId,
      ),
    );
    if (startResult.status === 'SKIPPED') {
      const skipped: IncidentInvestigationWorkflowOutcome = {
        status: 'SKIPPED',
      };
      ctx.set(OUTCOME_KEY, skipped);
      return skipped;
    }

    const contextPayload = await ctx.run('build-context', () =>
      this.contextBuilder.build(input.incidentId, input.investigationId),
    );

    try {
      await ctx.run('dispatch-sre-agent', async () => {
        try {
          await this.dispatcher.dispatch(contextPayload);
        } catch (error) {
          if (error instanceof SreAgentDispatchTerminalError) {
            throw new restate.TerminalError(error.message, { errorCode: 400 });
          }
          throw error;
        }
      });
    } catch (error) {
      if (error instanceof restate.TerminalError) {
        await ctx.run('mark-dispatch-failed', () =>
          this.lifecycle.recordInvestigationFailure(
            input.incidentId,
            input.investigationId,
            'DISPATCH_REJECTED',
          ),
        );
        const failed: IncidentInvestigationWorkflowOutcome = {
          status: 'FAILED',
          failureCode: 'DISPATCH_REJECTED',
        };
        ctx.set(OUTCOME_KEY, failed);
        return failed;
      }
      throw error;
    }

    const timeoutSeconds =
      this.config.get<number>('INCIDENT_INVESTIGATION_TIMEOUT_SECONDS') ?? 120;

    const winner = await restate.RestatePromise.race([
      ctx
        .promise<boolean>(REPORT_PROMISE)
        .get()
        .map(() => 'REPORT' as const),
      ctx.sleep({ seconds: timeoutSeconds }).map(() => 'TIMEOUT' as const),
    ]);

    if (winner === 'TIMEOUT') {
      await ctx.run('mark-timed-out', () =>
        this.lifecycle.recordInvestigationFailure(
          input.incidentId,
          input.investigationId,
          'TIMED_OUT',
        ),
      );
      const timedOut: IncidentInvestigationWorkflowOutcome = {
        status: 'TIMED_OUT',
        failureCode: 'TIMED_OUT',
      };
      ctx.set(OUTCOME_KEY, timedOut);
      return timedOut;
    }

    const completed: IncidentInvestigationWorkflowOutcome = {
      status: 'COMPLETED',
    };
    ctx.set(OUTCOME_KEY, completed);
    return completed;
  }

  async reportReceived(ctx: restate.WorkflowSharedContext): Promise<void> {
    await ctx.promise<boolean>(REPORT_PROMISE).resolve(true);
  }

  getStatus(
    ctx: restate.WorkflowSharedContext,
  ): Promise<IncidentInvestigationWorkflowOutcome | null> {
    return ctx.get<IncidentInvestigationWorkflowOutcome>(OUTCOME_KEY);
  }
}

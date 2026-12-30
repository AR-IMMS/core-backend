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

export type InvestigationReportSignal =
  | { readonly status: 'COMPLETED' }
  | { readonly status: 'FAILED'; readonly failureCode: string };

export type IncidentInvestigationWorkflowContract = {
  run(
    ctx: restate.WorkflowContext,
    input: IncidentInvestigationWorkflowInput,
  ): Promise<IncidentInvestigationWorkflowOutcome>;
  reportReceived(ctx: restate.WorkflowSharedContext): Promise<void>;
  reportFailed(
    ctx: restate.WorkflowSharedContext,
    failureCode: string,
  ): Promise<void>;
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
        reportFailed: (
          ctx: restate.WorkflowSharedContext,
          failureCode: string,
        ) => this.reportFailed(ctx, failureCode),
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
        .promise<InvestigationReportSignal>(REPORT_PROMISE)
        .get()
        .map((signal) => ({ kind: 'SIGNAL' as const, signal })),
      ctx
        .sleep({ seconds: timeoutSeconds })
        .map(() => ({ kind: 'TIMEOUT' as const })),
    ]);

    if (winner.kind === 'TIMEOUT') {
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

    if (winner.signal?.status === 'FAILED') {
      const failureCode = winner.signal.failureCode || 'AGENT_EXECUTION_ERROR';
      await ctx.run('mark-agent-failed', () =>
        this.lifecycle.recordInvestigationFailure(
          input.incidentId,
          input.investigationId,
          failureCode,
        ),
      );
      const failed: IncidentInvestigationWorkflowOutcome = {
        status: 'FAILED',
        failureCode,
      };
      ctx.set(OUTCOME_KEY, failed);
      return failed;
    }

    const completed: IncidentInvestigationWorkflowOutcome = {
      status: 'COMPLETED',
    };
    ctx.set(OUTCOME_KEY, completed);
    return completed;
  }

  async reportReceived(ctx: restate.WorkflowSharedContext): Promise<void> {
    await ctx
      .promise<InvestigationReportSignal>(REPORT_PROMISE)
      .resolve({ status: 'COMPLETED' });
  }

  async reportFailed(
    ctx: restate.WorkflowSharedContext,
    failureCode: string,
  ): Promise<void> {
    await ctx.promise<InvestigationReportSignal>(REPORT_PROMISE).resolve({
      status: 'FAILED',
      failureCode: failureCode?.trim() || 'AGENT_EXECUTION_ERROR',
    });
  }

  getStatus(
    ctx: restate.WorkflowSharedContext,
  ): Promise<IncidentInvestigationWorkflowOutcome | null> {
    return ctx.get<IncidentInvestigationWorkflowOutcome>(OUTCOME_KEY);
  }
}

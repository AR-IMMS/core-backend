import { Injectable } from '@nestjs/common';
import * as restate from '@restatedev/restate-sdk';
import {
  RestateHandler,
  type RestateDefinitionProvider,
} from '@platform/orchestration';
import { ScheduleProposalUseCases } from '../../application/schedule-proposal.use-cases';
import { SCHEDULING_SCAN_WORKFLOW_NAME } from './scheduling-submission-auth';

export interface ProactiveScanWorkflowInput {
  readonly scanId: string;
  readonly lookbackDays: number;
  readonly horizonDays: number;
}

export type ProactiveScanWorkflowContract = {
  run(
    ctx: restate.WorkflowContext,
    input: ProactiveScanWorkflowInput,
  ): Promise<{ readonly scanId: string }>;
};

@RestateHandler()
@Injectable()
export class ProactiveSchedulingScanWorkflow implements RestateDefinitionProvider {
  constructor(private readonly proposals: ScheduleProposalUseCases) {}

  getDefinition() {
    return restate.workflow({
      name: SCHEDULING_SCAN_WORKFLOW_NAME,
      options: { ingressPrivate: true },
      handlers: {
        run: (
          ctx: restate.WorkflowContext,
          input: ProactiveScanWorkflowInput,
        ) => this.run(ctx, input),
      },
    });
  }

  async run(
    ctx: restate.WorkflowContext,
    input: ProactiveScanWorkflowInput,
  ): Promise<{ readonly scanId: string }> {
    await ctx.run('trigger-proactive-scan', () =>
      this.proposals.triggerProactiveScan(
        {
          lookback_days: input.lookbackDays,
          horizon_days: input.horizonDays,
          skipWorkflowFallback: true,
        },
        { type: 'system', id: 'scheduling:proactive-scan-workflow' },
      ),
    );
    return { scanId: input.scanId };
  }
}

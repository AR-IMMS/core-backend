import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as restate from '@restatedev/restate-sdk';
import {
  RestateHandler,
  type RestateDefinitionProvider,
} from '@platform/orchestration';
import type { IncidentInvestigationWorkflowContract } from './incident-investigation.workflow';
import {
  INCIDENT_INVESTIGATION_INGRESS_NAME,
  INCIDENT_INVESTIGATION_WORKFLOW_NAME,
  verifyInvestigationSubmission,
  type InvestigationSubmissionMessage,
} from './investigation-submission-auth';

/** Public HMAC-authenticated Restate ingress for incident investigations. */
@RestateHandler()
@Injectable()
export class IncidentInvestigationIngressService implements RestateDefinitionProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  getDefinition() {
    return restate.service({
      name: INCIDENT_INVESTIGATION_INGRESS_NAME,
      handlers: {
        submit: (ctx: restate.Context, input: unknown) =>
          this.submit(ctx, input),
        signalReport: (ctx: restate.Context, input: unknown) =>
          this.signalReport(ctx, input),
        signalFailure: (ctx: restate.Context, input: unknown) =>
          this.signalFailure(ctx, input),
      },
    });
  }

  async submit(ctx: restate.Context, input: unknown): Promise<void> {
    const message = await this.authenticate(ctx, input, 'submit');
    ctx
      .workflowSendClient<IncidentInvestigationWorkflowContract>(
        { name: INCIDENT_INVESTIGATION_WORKFLOW_NAME },
        message.investigation_id,
      )
      .run({
        investigationId: message.investigation_id,
        incidentId: message.incident_id,
      });
  }

  async signalReport(ctx: restate.Context, input: unknown): Promise<void> {
    const message = await this.authenticate(ctx, input, 'signalReport');
    await ctx
      .workflowClient<IncidentInvestigationWorkflowContract>(
        { name: INCIDENT_INVESTIGATION_WORKFLOW_NAME },
        message.investigation_id,
      )
      .reportReceived();
  }

  async signalFailure(ctx: restate.Context, input: unknown): Promise<void> {
    const message = await this.authenticate(ctx, input, 'signalFailure');
    await ctx
      .workflowClient<IncidentInvestigationWorkflowContract>(
        { name: INCIDENT_INVESTIGATION_WORKFLOW_NAME },
        message.investigation_id,
      )
      .reportFailed(message.failure_code ?? 'AGENT_EXECUTION_ERROR');
  }

  private async authenticate(
    ctx: restate.Context,
    input: unknown,
    action: InvestigationSubmissionMessage['action'],
  ): Promise<InvestigationSubmissionMessage> {
    const verified = await ctx.run(`authenticate-investigation-${action}`, () =>
      verifyInvestigationSubmission(
        input,
        this.config.get<string>('INCIDENT_INVESTIGATION_SUBMISSION_KEY'),
        action,
        Date.now(),
      ),
    );
    if (!verified) {
      throw new restate.TerminalError('INVALID_INVESTIGATION_CALLER', {
        errorCode: 403,
      });
    }
    return verified;
  }
}

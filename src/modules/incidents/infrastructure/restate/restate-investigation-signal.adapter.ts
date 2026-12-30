import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RestateClient } from '@platform/orchestration';
import type { InvestigationWorkflowSignalPort } from '../../application/investigation-workflow-signal.port';
import {
  INCIDENT_INVESTIGATION_INGRESS_NAME,
  signInvestigationSubmission,
  type InvestigationIngressContract,
} from '../../presentation/restate/investigation-submission-auth';

@Injectable()
export class RestateInvestigationSignalAdapter implements InvestigationWorkflowSignalPort {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Optional() private readonly restate?: RestateClient,
  ) {}

  async submitInvestigation(input: {
    readonly investigationId: string;
    readonly incidentId: string;
  }): Promise<void> {
    await this.send('submit', input.investigationId, input.incidentId);
  }

  async reportReceived(input: {
    readonly investigationId: string;
    readonly incidentId: string;
  }): Promise<void> {
    await this.send('signalReport', input.investigationId, input.incidentId);
  }

  async reportFailed(input: {
    readonly investigationId: string;
    readonly incidentId: string;
    readonly failureCode: string;
  }): Promise<void> {
    await this.send(
      'signalFailure',
      input.investigationId,
      input.incidentId,
      input.failureCode,
    );
  }

  private async send(
    action: 'submit' | 'signalReport' | 'signalFailure',
    investigationId: string,
    incidentId: string,
    failureCode?: string,
  ): Promise<void> {
    if (!this.restate) {
      throw new Error('RestateClient is unavailable');
    }
    const key = this.config.get<string>(
      'INCIDENT_INVESTIGATION_SUBMISSION_KEY',
    );
    if (!key) {
      throw new Error(
        'INCIDENT_INVESTIGATION_SUBMISSION_KEY is not configured',
      );
    }
    const signed = signInvestigationSubmission(
      {
        action,
        investigation_id: investigationId,
        incident_id: incidentId,
        ...(failureCode ? { failure_code: failureCode } : {}),
        issued_at: Date.now(),
      },
      key,
    );
    const client = this.restate
      .getIngress()
      .serviceClient<InvestigationIngressContract>({
        name: INCIDENT_INVESTIGATION_INGRESS_NAME,
      });

    if (action === 'submit') {
      await client.submit(signed);
    } else if (action === 'signalFailure') {
      await client.signalFailure(signed);
    } else {
      await client.signalReport(signed);
    }
  }
}

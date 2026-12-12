import { Inject, Injectable } from '@nestjs/common';
import type { EventConsumerPort } from '@platform/events';
import {
  INCIDENT_INVESTIGATION_REQUESTED_EVENT_TYPE,
  INCIDENT_INVESTIGATION_REQUESTED_EVENT_VERSION,
  type IncidentInvestigationRequestedFact,
} from '../contracts/investigation-events.contract';
import {
  INVESTIGATION_WORKFLOW_SIGNAL_PORT,
  type InvestigationWorkflowSignalPort,
} from './investigation-workflow-signal.port';

const RETRY_DELAYS_MS = [1_000, 5_000, 15_000, 60_000] as const;

/** Outbox consumer that starts durable Restate investigations upon Operator confirmation. */
@Injectable()
export class InvestigationDispatchConsumer implements EventConsumerPort<IncidentInvestigationRequestedFact> {
  readonly consumerId = 'incidents-investigation-dispatch';
  readonly subscriptions = [
    {
      eventType: INCIDENT_INVESTIGATION_REQUESTED_EVENT_TYPE,
      eventVersion: INCIDENT_INVESTIGATION_REQUESTED_EVENT_VERSION,
    },
  ] as const;
  readonly retryPolicy = {
    maxAttempts: 5,
    retryDelaysMs: RETRY_DELAYS_MS,
  };

  constructor(
    @Inject(INVESTIGATION_WORKFLOW_SIGNAL_PORT)
    private readonly workflowSignal: InvestigationWorkflowSignalPort,
  ) {}

  async handle(fact: IncidentInvestigationRequestedFact): Promise<void> {
    if (
      fact.event_type !== INCIDENT_INVESTIGATION_REQUESTED_EVENT_TYPE ||
      fact.event_version !== INCIDENT_INVESTIGATION_REQUESTED_EVENT_VERSION
    ) {
      throw new Error('Unsupported incident investigation requested fact');
    }

    await this.workflowSignal.submitInvestigation({
      investigationId: fact.payload.investigation_id,
      incidentId: fact.payload.incident_id,
    });
  }
}

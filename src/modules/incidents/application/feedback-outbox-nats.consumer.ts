import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { BusinessFactEnvelope, EventConsumerPort } from '@platform/events';
import {
  INCIDENT_SUBJECT_FEEDBACK_SUBMITTED,
  NatsJetStreamService,
} from '@platform/nats';
import {
  INCIDENT_FEEDBACK_SUBMITTED_EVENT_TYPE,
  INCIDENT_FEEDBACK_SUBMITTED_EVENT_VERSION,
} from '../contracts/v1/feedback-events.v1';

export interface FeedbackNatsPublisher {
  isEnabled(): boolean;
  publishEvent(subject: string, payload: unknown, msgID: string): Promise<void>;
}

/**
 * Publishes `incidents.feedback.submitted` (v1) outbox facts to NATS JetStream
 * subject `incidents.feedback.submitted.v1` for the Data Platform knowledge flywheel.
 */
@Injectable()
export class FeedbackOutboxNatsConsumer implements EventConsumerPort {
  private readonly logger = new Logger(FeedbackOutboxNatsConsumer.name);

  readonly consumerId = 'incident-feedback-nats';
  readonly subscriptions = [
    {
      eventType: INCIDENT_FEEDBACK_SUBMITTED_EVENT_TYPE,
      eventVersion: INCIDENT_FEEDBACK_SUBMITTED_EVENT_VERSION,
    },
  ] as const;

  constructor(
    @Optional()
    @Inject(NatsJetStreamService)
    private readonly nats?: FeedbackNatsPublisher,
  ) {}

  async handle(fact: BusinessFactEnvelope): Promise<void> {
    if (
      fact.event_type !== INCIDENT_FEEDBACK_SUBMITTED_EVENT_TYPE ||
      fact.event_version !== INCIDENT_FEEDBACK_SUBMITTED_EVENT_VERSION
    ) {
      throw new TypeError(
        `FeedbackOutboxNatsConsumer only accepts ${INCIDENT_FEEDBACK_SUBMITTED_EVENT_TYPE} v1`,
      );
    }

    if (!this.nats?.isEnabled()) {
      this.logger.debug(
        `NATS disabled; skipping publish for feedback event ${fact.event_id}`,
      );
      return;
    }

    await this.nats.publishEvent(
      INCIDENT_SUBJECT_FEEDBACK_SUBMITTED,
      {
        event_id: fact.event_id,
        event_type: fact.event_type,
        event_version: fact.event_version,
        producer: fact.producer,
        occurred_at: fact.occurred_at,
        resource: fact.resource,
        payload: fact.payload,
        context: fact.context,
      },
      fact.event_id,
    );
  }
}

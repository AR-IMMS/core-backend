/* eslint-disable @typescript-eslint/unbound-method */
import type { BusinessFactEnvelope } from '@platform/events';
import { INCIDENT_SUBJECT_FEEDBACK_SUBMITTED } from '@platform/nats';
import {
  INCIDENT_FEEDBACK_SUBMITTED_EVENT_TYPE,
  INCIDENT_FEEDBACK_SUBMITTED_EVENT_VERSION,
} from '../../contracts/v1/feedback-events.v1';
import {
  FeedbackOutboxNatsConsumer,
  type FeedbackNatsPublisher,
} from '../feedback-outbox-nats.consumer';

function sampleFact(): BusinessFactEnvelope {
  return {
    event_id: 'ev-fb-101',
    event_type: INCIDENT_FEEDBACK_SUBMITTED_EVENT_TYPE,
    event_version: INCIDENT_FEEDBACK_SUBMITTED_EVENT_VERSION,
    producer: 'incidents',
    occurred_at: '2026-12-21T05:00:00Z',
    resource: {
      type: 'incidents.incident',
      id: 'inc-101',
      sequence: 5,
    },
    payload: {
      incident_id: 'inc-101',
      investigation_id: 'inv-101',
      label: 'accurate',
      confirmed_root_cause: 'CRAC-01 compressor tripped',
      effective_steps: ['Switch to CRAC-02'],
      verified_by_engineer: true,
      notes: 'Verified on site',
      submitted_at: '2026-12-21T05:00:00Z',
    },
    context: {},
  };
}

describe('FeedbackOutboxNatsConsumer', () => {
  it('publishes v1 feedback envelope to incidents.feedback.submitted.v1 when NATS is enabled', async () => {
    const nats: jest.Mocked<FeedbackNatsPublisher> = {
      isEnabled: jest.fn().mockReturnValue(true),
      publishEvent: jest.fn().mockResolvedValue(undefined),
    };
    const consumer = new FeedbackOutboxNatsConsumer(nats);
    const fact = sampleFact();

    await consumer.handle(fact);

    expect(nats.publishEvent).toHaveBeenCalledWith(
      INCIDENT_SUBJECT_FEEDBACK_SUBMITTED,
      expect.objectContaining({
        event_id: 'ev-fb-101',
        event_type: 'incidents.feedback.submitted',
        event_version: 1,
        payload: {
          incident_id: 'inc-101',
          investigation_id: 'inv-101',
          label: 'accurate',
          confirmed_root_cause: 'CRAC-01 compressor tripped',
          effective_steps: ['Switch to CRAC-02'],
          verified_by_engineer: true,
          notes: 'Verified on site',
          submitted_at: '2026-12-21T05:00:00Z',
        },
      }),
      'ev-fb-101',
    );
  });

  it('no-ops cleanly when NATS is disabled and rejects wrong event type', async () => {
    const nats: jest.Mocked<FeedbackNatsPublisher> = {
      isEnabled: jest.fn().mockReturnValue(false),
      publishEvent: jest.fn(),
    };
    const consumer = new FeedbackOutboxNatsConsumer(nats);

    await consumer.handle(sampleFact());
    expect(nats.publishEvent).not.toHaveBeenCalled();

    await expect(
      consumer.handle({ ...sampleFact(), event_type: 'other.event' }),
    ).rejects.toThrow(TypeError);
  });
});

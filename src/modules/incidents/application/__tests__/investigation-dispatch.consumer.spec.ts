/* eslint-disable @typescript-eslint/unbound-method */
import {
  INCIDENT_INVESTIGATION_REQUESTED_EVENT_TYPE,
  INCIDENT_INVESTIGATION_REQUESTED_EVENT_VERSION,
  type IncidentInvestigationRequestedFact,
} from '../../contracts';
import { InvestigationDispatchConsumer } from '../investigation-dispatch.consumer';
import type { InvestigationWorkflowSignalPort } from '../investigation-workflow-signal.port';

describe('InvestigationDispatchConsumer', () => {
  it('submits Restate workflow for matching investigation.requested fact', async () => {
    const port: jest.Mocked<InvestigationWorkflowSignalPort> = {
      submitInvestigation: jest.fn().mockResolvedValue(undefined),
      reportReceived: jest.fn().mockResolvedValue(undefined),
    };
    const consumer = new InvestigationDispatchConsumer(port);
    const fact: IncidentInvestigationRequestedFact = {
      event_id: 'ev-1',
      event_type: INCIDENT_INVESTIGATION_REQUESTED_EVENT_TYPE,
      event_version: INCIDENT_INVESTIGATION_REQUESTED_EVENT_VERSION,
      producer: 'incidents',
      occurred_at: '2026-12-12T10:00:00Z',
      resource: { type: 'incidents.incident', id: 'inc-1', sequence: 2 },
      payload: { incident_id: 'inc-1', investigation_id: 'inv-1' },
      context: {},
    };

    await consumer.handle(fact);
    expect(port.submitInvestigation).toHaveBeenCalledWith({
      incidentId: 'inc-1',
      investigationId: 'inv-1',
    });
  });

  it('rejects unsupported event versions', async () => {
    const port: jest.Mocked<InvestigationWorkflowSignalPort> = {
      submitInvestigation: jest.fn(),
      reportReceived: jest.fn(),
    };
    const consumer = new InvestigationDispatchConsumer(port);
    await expect(
      consumer.handle({
        event_id: 'ev-2',
        event_type: 'other.event',
        event_version: 99,
      } as unknown as IncidentInvestigationRequestedFact),
    ).rejects.toThrow('Unsupported');
  });
});

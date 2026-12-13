import { FleetConflictError } from '../../../application/ports/fleet/fleet-errors';
import {
  classifyEnrollmentMessageAction,
  parseEnrollmentCompletedMessage,
} from '../fleet-enrollment-nats.consumer';

const VALID_EVENT = {
  event_id: 'enrollment:inv-1',
  event_type: 'fleet.enrollment.completed',
  schema_version: 2,
  occurred_at: '2026-12-13T10:00:00Z',
  data: {
    operation_id: 'inv-1',
    invitation_id: 'inv-1',
    installation_id: '11111111-1111-4111-8111-111111111111',
    node_id: 'node-1',
    fleet_binding_id: '22222222-2222-4222-8222-222222222222',
  },
};

describe('FleetEnrollmentNatsConsumer helpers', () => {
  test('parses valid JSON enrollment events including optional operation_id', () => {
    const parsed = parseEnrollmentCompletedMessage(JSON.stringify(VALID_EVENT));
    expect(parsed).toEqual(VALID_EVENT);

    const noOpEvent = {
      ...VALID_EVENT,
      data: {
        invitation_id: 'inv-1',
        installation_id: VALID_EVENT.data.installation_id,
        node_id: 'node-1',
        fleet_binding_id: VALID_EVENT.data.fleet_binding_id,
      },
    };
    expect(
      parseEnrollmentCompletedMessage(
        Buffer.from(JSON.stringify(noOpEvent), 'utf8'),
      ),
    ).toEqual(noOpEvent);
  });

  test('terms malformed payloads or mismatched event_id without calling use case', async () => {
    const executeEvent = jest.fn();

    await expect(
      classifyEnrollmentMessageAction('{bad-json', { executeEvent }),
    ).resolves.toBe('term');
    await expect(
      classifyEnrollmentMessageAction(
        JSON.stringify({ ...VALID_EVENT, event_id: 'enrollment:other' }),
        { executeEvent },
      ),
    ).resolves.toBe('term');
    expect(executeEvent).not.toHaveBeenCalled();
  });

  test('acks bound/historical/self-heal outcomes', async () => {
    const executeEvent = jest
      .fn()
      .mockResolvedValueOnce({ outcome: 'BOUND' })
      .mockResolvedValueOnce({ outcome: 'SELF_HEAL_REVOKED' });

    await expect(
      classifyEnrollmentMessageAction(JSON.stringify(VALID_EVENT), {
        executeEvent,
      }),
    ).resolves.toBe('ack');
    await expect(
      classifyEnrollmentMessageAction(JSON.stringify(VALID_EVENT), {
        executeEvent,
      }),
    ).resolves.toBe('ack');
    expect(executeEvent).toHaveBeenCalledTimes(2);
  });

  test('terms permanent identity mismatch and naks transient failures', async () => {
    const executeEvent = jest
      .fn()
      .mockRejectedValueOnce(
        new FleetConflictError('FLEET_EVENT_IDENTITY_MISMATCH'),
      )
      .mockRejectedValueOnce(
        new FleetConflictError('NODE_STATE_CHANGED_DURING_ENROLLMENT'),
      )
      .mockRejectedValueOnce(new Error('mongodb timeout'));

    await expect(
      classifyEnrollmentMessageAction(JSON.stringify(VALID_EVENT), {
        executeEvent,
      }),
    ).resolves.toBe('term');
    await expect(
      classifyEnrollmentMessageAction(JSON.stringify(VALID_EVENT), {
        executeEvent,
      }),
    ).resolves.toBe('nak');
    await expect(
      classifyEnrollmentMessageAction(JSON.stringify(VALID_EVENT), {
        executeEvent,
      }),
    ).resolves.toBe('nak');
  });
});

import {
  FleetAuditNatsConsumer,
  parseFleetNatsAuditMessage,
} from '../fleet-audit-nats.consumer';

describe('FleetAuditNatsConsumer', () => {
  it('parses valid fleet.audit.> JSON messages and persists idempotently', async () => {
    const appendIfAbsent = jest.fn().mockResolvedValue('inserted');
    const consumer = new FleetAuditNatsConsumer(undefined, {
      appendIfAbsent,
    });

    const payload = JSON.stringify({
      event_id: 'evt-nats-1',
      event_type: 'audit.fact',
      occurred_at: '2026-12-17T10:00:00.000Z',
      producer: 'agent-management',
      actor_id: 'drift-reconciler',
      actor_type: 'system',
      action: 'fleet.drift.healed',
      resource_type: 'fleet.assignment',
      resource_id: '11111111-1111-4111-8111-111111111111',
      outcome: 'success',
      details: { reason: 'opamp-status-drift' },
    });

    await expect(consumer.handleRawMessage(payload)).resolves.toBe('ack');
    expect(appendIfAbsent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'evt-nats-1',
        action: 'fleet.drift.healed',
        actor: { type: 'system', id: 'drift-reconciler' },
        resource: {
          type: 'fleet.assignment',
          id: '11111111-1111-4111-8111-111111111111',
        },
      }),
    );
  });

  it('terms malformed JSON messages and naks transient store failures', async () => {
    expect(parseFleetNatsAuditMessage('{bad-json')).toBeNull();

    const consumerTerm = new FleetAuditNatsConsumer(undefined, {
      appendIfAbsent: jest.fn(),
    });
    await expect(consumerTerm.handleRawMessage('not-json')).resolves.toBe(
      'term',
    );

    const consumerNak = new FleetAuditNatsConsumer(undefined, {
      appendIfAbsent: jest.fn().mockRejectedValue(new Error('db down')),
    });
    await expect(
      consumerNak.handleRawMessage(
        JSON.stringify({
          event_id: 'evt-2',
          occurred_at: '2026-12-17T10:00:00.000Z',
          action: 'fleet.otlp.credential_rotated',
          resource_type: 'fleet.agent',
          resource_id: 'a1',
        }),
      ),
    ).resolves.toBe('nak');
  });
});

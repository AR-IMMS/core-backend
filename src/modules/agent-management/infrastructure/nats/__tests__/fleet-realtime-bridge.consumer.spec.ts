import type { NatsJetStreamService } from '@platform/nats';
import type { PlatformRealtimePublisherPort } from '@platform/realtime';
import type { BindingProjectionPort } from '../../../application/binding/binding-projection.port';
import {
  BRIDGE_ROUTES,
  FleetRealtimeBridgeConsumer,
} from '../fleet-realtime-bridge.consumer';

describe('FleetRealtimeBridgeConsumer', () => {
  const publish = jest.fn().mockResolvedValue(undefined);
  const realtime: PlatformRealtimePublisherPort = { publish };
  const findActiveByAgentId = jest.fn();
  const bindings = {
    findActiveByAgentId,
  } as unknown as BindingProjectionPort;
  const nats = { isEnabled: () => false } as unknown as NatsJetStreamService;

  const consumer = new FleetRealtimeBridgeConsumer(nats, realtime, bindings);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const routeByType = (sseEventType: string) => {
    const found = BRIDGE_ROUTES.find((r) => r.sseEventType === sseEventType);
    if (!found) throw new Error(`missing route ${sseEventType}`);
    return found;
  };

  it('bridges agent.connectivity_changed and enriches node_id from bindings', async () => {
    findActiveByAgentId.mockResolvedValueOnce({ nodeId: 'node-uuid-1' });
    await consumer.bridgeRawMessage(
      JSON.stringify({
        event_id: 'conn:a1:e1:ONLINE:123',
        event_type: 'fleet.agent.connectivity_changed',
        occurred_at: '2026-12-31T05:00:00.000Z',
        agent_id: 'a1',
        data: {
          agent_id: 'a1',
          enrollment_id: 'e1',
          connectivity: 'ONLINE',
          last_seen_at: '2026-12-31T05:00:00.000Z',
          occurred_at: '2026-12-31T05:00:00.000Z',
        },
      }),
      routeByType('agent.connectivity_changed'),
    );

    expect(findActiveByAgentId).toHaveBeenCalledWith('a1', 'e1');
    expect(publish).toHaveBeenCalledWith({
      event_id: 'conn:a1:e1:ONLINE:123',
      topic: 'fleet.agents',
      type: 'agent.connectivity_changed',
      occurred_at: '2026-12-31T05:00:00.000Z',
      entity_id: 'a1',
      payload: {
        topic: 'fleet.agents',
        agent_id: 'a1',
        node_id: 'node-uuid-1',
        connectivity: 'ONLINE',
        last_seen_at: '2026-12-31T05:00:00.000Z',
        occurred_at: '2026-12-31T05:00:00.000Z',
      },
    });
  });

  it('bridges agent.assignment_updated, invitation.changed, and agent.stale', async () => {
    await consumer.bridgeRawMessage(
      JSON.stringify({
        event_id: 'assign:a1:2:CONVERGED',
        occurred_at: '2026-12-31T05:01:00.000Z',
        agent_id: 'a1',
        data: {
          agent_id: 'a1',
          desired_revision_id: 'rev-1',
          state: 'CONVERGED',
          managed_by: 'POLICY',
          occurred_at: '2026-12-31T05:01:00.000Z',
        },
      }),
      routeByType('agent.assignment_updated'),
    );
    expect(publish).toHaveBeenLastCalledWith({
      event_id: 'assign:a1:2:CONVERGED',
      topic: 'fleet.agents',
      type: 'agent.assignment_updated',
      occurred_at: '2026-12-31T05:01:00.000Z',
      entity_id: 'a1',
      payload: {
        topic: 'fleet.agents',
        agent_id: 'a1',
        desired_revision_id: 'rev-1',
        state: 'CONVERGED',
        managed_by: 'POLICY',
        occurred_at: '2026-12-31T05:01:00.000Z',
      },
    });

    await consumer.bridgeRawMessage(
      JSON.stringify({
        event_id: 'inv:i1:CANCELLED',
        occurred_at: '2026-12-31T05:02:00.000Z',
        invitation_id: 'i1',
        data: {
          invitation_id: 'i1',
          node_id: 'node-9',
          status: 'CANCELLED',
          occurred_at: '2026-12-31T05:02:00.000Z',
        },
      }),
      routeByType('invitation.changed'),
    );
    expect(publish).toHaveBeenLastCalledWith({
      event_id: 'inv:i1:CANCELLED',
      topic: 'fleet.agents',
      type: 'invitation.changed',
      occurred_at: '2026-12-31T05:02:00.000Z',
      entity_id: 'i1',
      payload: {
        topic: 'fleet.agents',
        node_id: 'node-9',
        invitation_id: 'i1',
        status: 'CANCELLED',
        occurred_at: '2026-12-31T05:02:00.000Z',
      },
    });

    await consumer.bridgeRawMessage(
      JSON.stringify({
        event_id: 'stale:a1:e1',
        occurred_at: '2026-12-31T05:03:00.000Z',
        data: {
          agent_id: 'a1',
          enrollment_id: 'e1',
          node_id: 'node-9',
        },
      }),
      routeByType('agent.stale'),
    );
    expect(publish).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event_id: 'stale:a1:e1',
        topic: 'fleet.agents',
        type: 'agent.stale',
        entity_id: 'a1',
      }),
    );
  });

  it('rejects malformed JSON so consumer loop naks for retry/DLQ', async () => {
    await expect(
      consumer.bridgeRawMessage(
        '{not-json',
        routeByType('agent.assignment_updated'),
      ),
    ).rejects.toThrow();
    expect(publish).not.toHaveBeenCalled();
  });
});

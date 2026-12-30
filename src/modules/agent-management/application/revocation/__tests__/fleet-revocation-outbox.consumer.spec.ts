import {
  FLEET_AGENT_REVOKED_EVENT_TYPE,
  FLEET_AGENT_REVOKED_EVENT_VERSION,
  type FleetAgentRevokedFact,
} from '../../../contracts';
import {
  FleetNotFoundError,
  FleetUnavailableError,
} from '../../ports/fleet/fleet-errors';
import { FleetRevocationOutboxConsumer } from '../fleet-revocation-outbox.consumer';

describe('FleetRevocationOutboxConsumer', () => {
  const revokeAgent = jest.fn();
  const consumer = new FleetRevocationOutboxConsumer({ revokeAgent });

  const makeFact = (
    overrides: Partial<FleetAgentRevokedFact['payload']> = {},
  ): FleetAgentRevokedFact => ({
    event_id: 'evt-rev-1',
    event_type: FLEET_AGENT_REVOKED_EVENT_TYPE,
    event_version: FLEET_AGENT_REVOKED_EVENT_VERSION,
    producer: 'agent-management',
    occurred_at: '2026-12-13T00:00:00.000Z',
    resource: { type: 'fleet.binding', id: 'fleet:inv-1', sequence: 2 },
    payload: {
      binding_id: 'fleet:inv-1',
      agent_id: '11111111-1111-4111-8111-111111111111',
      enrollment_id: '22222222-2222-4222-8222-222222222222',
      node_id: 'node-1',
      reason: 'MANUAL_UNLINK',
      revoked_by: 'admin-1',
      ...overrides,
    },
    context: { request_id: 'req-rev-1' },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    revokeAgent.mockResolvedValue(undefined);
  });

  test('dispatches full enrolled agent revocation to FleetRevocationPort', async () => {
    await consumer.handle(makeFact());
    expect(revokeAgent).toHaveBeenCalledWith({
      agentId: '11111111-1111-4111-8111-111111111111',
      enrollmentId: '22222222-2222-4222-8222-222222222222',
      nodeId: 'node-1',
      reason: 'MANUAL_UNLINK',
      actor: { actorId: 'admin-1', requestId: 'req-rev-1' },
    });
  });

  test('dispatches pending-only revocation with omitted agentId/enrollmentId', async () => {
    await consumer.handle(
      makeFact({
        binding_id: null,
        agent_id: null,
        enrollment_id: null,
        reason: 'ASSET_RETIRED',
      }),
    );
    expect(revokeAgent).toHaveBeenCalledWith({
      nodeId: 'node-1',
      reason: 'ASSET_RETIRED',
      actor: { actorId: 'admin-1', requestId: 'req-rev-1' },
    });
  });

  test('treats FleetNotFoundError as idempotent success while propagating transient failures', async () => {
    revokeAgent.mockRejectedValueOnce(new FleetNotFoundError());
    await expect(consumer.handle(makeFact())).resolves.toBeUndefined();

    revokeAgent.mockRejectedValueOnce(new FleetUnavailableError(true));
    await expect(consumer.handle(makeFact())).rejects.toBeInstanceOf(
      FleetUnavailableError,
    );
  });

  test('publishes FleetAgentRevoked to NATS JetStream with event_id MsgID when enabled', async () => {
    const publishEvent = jest.fn().mockResolvedValue(undefined);
    const natsConsumer = new FleetRevocationOutboxConsumer(
      { revokeAgent },
      { isEnabled: () => true, publishEvent },
    );

    await natsConsumer.handle(makeFact());
    expect(publishEvent).toHaveBeenCalledWith(
      'fleet.agent.revoked',
      {
        event_id: 'evt-rev-1',
        event_type: FLEET_AGENT_REVOKED_EVENT_TYPE,
        event_version: FLEET_AGENT_REVOKED_EVENT_VERSION,
        occurred_at: '2026-12-13T00:00:00.000Z',
        payload: {
          binding_id: 'fleet:inv-1',
          agent_id: '11111111-1111-4111-8111-111111111111',
          enrollment_id: '22222222-2222-4222-8222-222222222222',
          node_id: 'node-1',
          reason: 'MANUAL_UNLINK',
          revoked_by: 'admin-1',
        },
      },
      'evt-rev-1',
    );
    expect(revokeAgent).not.toHaveBeenCalled();

    publishEvent.mockClear();
    await natsConsumer.handle(
      makeFact({
        binding_id: null,
        agent_id: null,
        enrollment_id: null,
        reason: 'ASSET_RETIRED',
      }),
    );
    expect(publishEvent).toHaveBeenCalledWith(
      'fleet.agent.revoked',
      {
        event_id: 'evt-rev-1',
        event_type: FLEET_AGENT_REVOKED_EVENT_TYPE,
        event_version: FLEET_AGENT_REVOKED_EVENT_VERSION,
        occurred_at: '2026-12-13T00:00:00.000Z',
        payload: {
          binding_id: null,
          agent_id: null,
          enrollment_id: null,
          node_id: 'node-1',
          reason: 'ASSET_RETIRED',
          revoked_by: 'admin-1',
        },
      },
      'evt-rev-1',
    );
    expect(revokeAgent).not.toHaveBeenCalled();
  });

  test('emits deterministic agent.revoked SSE event after dispatch', async () => {
    const publish = jest.fn().mockResolvedValue(undefined);
    const rtConsumer = new FleetRevocationOutboxConsumer(
      { revokeAgent },
      undefined,
      { publish },
    );
    await rtConsumer.handle(makeFact());
    expect(publish).toHaveBeenCalledWith({
      event_id: 'agent-revoked:evt-rev-1',
      topic: 'fleet.agents',
      type: 'agent.revoked',
      occurred_at: '2026-12-13T00:00:00.000Z',
      entity_id: '11111111-1111-4111-8111-111111111111',
      payload: {
        topic: 'fleet.agents',
        agent_id: '11111111-1111-4111-8111-111111111111',
        node_id: 'node-1',
        status: 'REVOKED',
        reason: 'MANUAL_UNLINK',
        occurred_at: '2026-12-13T00:00:00.000Z',
      },
    });
  });
});

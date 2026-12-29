import type {
  PlatformRealtimePublisherPort,
  RealtimeEventEnvelope,
} from '@platform/realtime';
import type { AssetDiscoverySnapshot } from '@modules/asset-topology/contracts';
import { classifyDiscoveryMessageAction } from './fleet-agent-discovery-nats.consumer';

describe('FleetAgentDiscoveryNatsConsumer', () => {
  it('updates asset discovery projection and emits fleet.agents SSE event', async () => {
    const saved: Array<{ agentId: string; discovery: AssetDiscoverySnapshot }> =
      [];
    const emitted: RealtimeEventEnvelope[] = [];
    const realtime: PlatformRealtimePublisherPort = {
      publish: (event) => {
        emitted.push(event as unknown as RealtimeEventEnvelope);
        return Promise.resolve();
      },
    };
    const payload = JSON.stringify({
      event_id: 'discovery:11111111-1111-4111-8111-111111111111:abcd1234',
      event_type: 'fleet.agent.discovery_updated',
      schema_version: 1,
      occurred_at: '2026-12-29T01:00:00Z',
      data: {
        agent_id: '11111111-1111-4111-8111-111111111111',
        docker_access: 'accessible',
        detected_stacks: [
          {
            stack: 'mongodb',
            supported: true,
            source: 'docker_container',
            confidence: 'high',
            name: 'mongo',
            image: 'mongo:7.0',
            container_name: 'ar-imms-mongodb-1',
            ports: [27017],
          },
          {
            stack: 'unknown',
            supported: false,
            source: 'docker_container',
            confidence: 'high',
            name: 'traefik',
            image: 'traefik:v3',
          },
        ],
        recommended_templates: [
          {
            template_id: 'mongodb-metrics-otlp',
            name: 'MongoDB Metrics',
            stack: 'mongodb',
            signal: 'metrics',
          },
        ],
        scanned_at: '2026-12-29T01:00:00Z',
      },
    });

    const action = await classifyDiscoveryMessageAction(
      payload,
      {
        updateDiscoveryByAgentId: (input) => {
          saved.push(input);
          return Promise.resolve(true);
        },
      },
      realtime,
    );

    expect(action).toBe('ack');
    expect(saved).toHaveLength(1);
    expect(saved[0]?.discovery.detectedStacks).toHaveLength(2);
    expect(saved[0]?.discovery.recommendedTemplates[0]?.templateId).toBe(
      'mongodb-metrics-otlp',
    );
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      topic: 'fleet.agents',
      type: 'agent.discovery_updated',
      entity_id: '11111111-1111-4111-8111-111111111111',
    });
  });

  it('terms malformed payloads', async () => {
    const action = await classifyDiscoveryMessageAction('{invalid', {
      updateDiscoveryByAgentId: () => Promise.resolve(false),
    });
    expect(action).toBe('term');
  });
});

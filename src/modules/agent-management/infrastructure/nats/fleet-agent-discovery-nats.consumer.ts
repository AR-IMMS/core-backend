import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  ASSET_TOPOLOGY_AGENT_PROJECTION_PORT,
  type AssetAgentProjectionCommands,
  type AssetDiscoverySnapshot,
} from '@modules/asset-topology/contracts';
import {
  FLEET_EVENTS_STREAM,
  FLEET_SUBJECT_AGENT_DISCOVERY_UPDATED,
  NatsJetStreamService,
} from '@platform/nats';
import {
  REALTIME_EVENT_PUBLISHER_PORT,
  type PlatformRealtimePublisherPort,
} from '@platform/realtime';
import type { ConsumerMessages } from 'nats';
import { z } from 'zod';

const canonicalUuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

const detectedStackSchema = z.object({
  stack: z.enum([
    'postgresql',
    'mongodb',
    'redis',
    'docker',
    'host',
    'unknown',
  ]),
  supported: z.boolean(),
  source: z.enum([
    'docker_container',
    'host_process',
    'tcp_port',
    'host_baseline',
  ]),
  confidence: z.enum(['high', 'medium']),
  name: z.string().trim().max(128).optional(),
  image: z.string().trim().max(128).optional(),
  container_name: z.string().trim().max(128).optional(),
  endpoint_hint: z.string().trim().max(128).optional(),
  ports: z.array(z.number().int().min(1).max(65535)).max(16).optional(),
});

const recommendedTemplateSchema = z.object({
  template_id: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(128),
  stack: z.string().trim().min(1).max(64),
  signal: z.string().trim().min(1).max(32),
});

const agentDiscoveryUpdatedSchema = z.object({
  event_id: z.string().min(1).max(160),
  event_type: z.literal('fleet.agent.discovery_updated'),
  schema_version: z.literal(1),
  occurred_at: z.iso.datetime({ offset: true }),
  data: z.object({
    agent_id: canonicalUuidSchema,
    docker_access: z.enum(['accessible', 'permission_denied', 'unavailable']),
    detected_stacks: z.array(detectedStackSchema).max(30),
    recommended_templates: z.array(recommendedTemplateSchema).max(50),
    scanned_at: z.iso.datetime({ offset: true }),
  }),
});

export type AgentDiscoveryUpdatedEvent = z.infer<
  typeof agentDiscoveryUpdatedSchema
>;
export type DiscoveryMessageDisposition = 'ack' | 'term' | 'nak';

export function parseAgentDiscoveryUpdatedMessage(
  raw: Uint8Array | string,
): AgentDiscoveryUpdatedEvent | null {
  const text =
    typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    return null;
  }
  const result = agentDiscoveryUpdatedSchema.safeParse(parsedJson);
  return result.success ? result.data : null;
}

export function toAssetDiscoverySnapshot(
  event: AgentDiscoveryUpdatedEvent,
): AssetDiscoverySnapshot {
  const { data } = event;
  return {
    dockerAccess: data.docker_access,
    detectedStacks: data.detected_stacks.map((s) => ({
      stack: s.stack,
      supported: s.supported,
      source: s.source,
      confidence: s.confidence,
      ...(s.name ? { name: s.name } : {}),
      ...(s.image ? { image: s.image } : {}),
      ...(s.container_name ? { containerName: s.container_name } : {}),
      ...(s.endpoint_hint ? { endpointHint: s.endpoint_hint } : {}),
      ...(s.ports ? { ports: [...s.ports] } : {}),
    })),
    recommendedTemplates: data.recommended_templates.map((t) => ({
      templateId: t.template_id,
      name: t.name,
      stack: t.stack,
      signal: t.signal,
    })),
    scannedAt: data.scanned_at,
  };
}

export async function classifyDiscoveryMessageAction(
  raw: Uint8Array | string,
  projection: Pick<AssetAgentProjectionCommands, 'updateDiscoveryByAgentId'>,
  realtime?: PlatformRealtimePublisherPort,
  logger?: Logger,
): Promise<DiscoveryMessageDisposition> {
  const event = parseAgentDiscoveryUpdatedMessage(raw);
  if (!event) {
    logger?.warn('Dropping malformed fleet.agent.discovery_updated message');
    return 'term';
  }
  try {
    await projection.updateDiscoveryByAgentId({
      agentId: event.data.agent_id,
      discovery: toAssetDiscoverySnapshot(event),
    });
    if (realtime) {
      try {
        await realtime.publish({
          event_id: event.event_id,
          topic: 'fleet.agents',
          type: 'agent.discovery_updated',
          occurred_at: event.occurred_at,
          entity_id: event.data.agent_id,
          payload: {
            agent_id: event.data.agent_id,
            docker_access: event.data.docker_access,
            detected_stacks: event.data.detected_stacks,
            recommended_templates: event.data.recommended_templates,
            scanned_at: event.data.scanned_at,
          },
        });
      } catch {
        // Best-effort SSE broadcast.
      }
    }
    return 'ack';
  } catch (error) {
    logger?.warn(
      `Retrying discovery update ${event.event_id}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 'nak';
  }
}

/** Durable NATS JetStream consumer for `fleet.agent.discovery_updated` facts. */
@Injectable()
export class FleetAgentDiscoveryNatsConsumer
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(FleetAgentDiscoveryNatsConsumer.name);
  private messages: ConsumerMessages | null = null;
  private loopPromise: Promise<void> | null = null;

  constructor(
    private readonly nats: NatsJetStreamService,
    @Inject(ASSET_TOPOLOGY_AGENT_PROJECTION_PORT)
    private readonly assetAgentProjection: AssetAgentProjectionCommands,
    @Optional()
    @Inject(REALTIME_EVENT_PUBLISHER_PORT)
    private readonly realtime?: PlatformRealtimePublisherPort,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.nats.isEnabled()) {
      return;
    }
    this.messages = await this.nats.consumeDurable({
      stream: FLEET_EVENTS_STREAM,
      durableName: 'core-backend-agent-discovery',
      filterSubject: FLEET_SUBJECT_AGENT_DISCOVERY_UPDATED,
      ackWaitMs: 30_000,
      maxDeliver: 10,
    });
    this.loopPromise = this.consumeLoop(this.messages);
  }

  private async consumeLoop(stream: ConsumerMessages): Promise<void> {
    try {
      for await (const msg of stream) {
        const action = await classifyDiscoveryMessageAction(
          msg.data,
          this.assetAgentProjection,
          this.realtime,
          this.logger,
        );
        if (action === 'ack') {
          msg.ack();
        } else if (action === 'term') {
          msg.term();
        } else {
          msg.nak(5_000);
        }
      }
    } catch (error) {
      this.logger.warn(
        `Agent discovery consumer loop exited: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.messages?.close();
    await this.loopPromise?.catch(() => undefined);
  }
}

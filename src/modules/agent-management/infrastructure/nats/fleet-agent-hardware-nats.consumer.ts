import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  ASSET_TOPOLOGY_AGENT_PROJECTION_PORT,
  type AssetAgentProjectionCommands,
  type AssetHardwareInfo,
} from '@modules/asset-topology/contracts';
import {
  FLEET_EVENTS_STREAM,
  FLEET_SUBJECT_AGENT_HARDWARE_UPDATED,
  NatsJetStreamService,
} from '@platform/nats';
import type { ConsumerMessages } from 'nats';
import { z } from 'zod';

const canonicalUuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

const boundedOptionalString = z.string().trim().max(256).optional();

const agentHardwareUpdatedSchema = z.object({
  event_id: z.string().min(1).max(160),
  event_type: z.literal('fleet.agent.hardware_updated'),
  schema_version: z.literal(1),
  occurred_at: z.iso.datetime({ offset: true }),
  data: z.object({
    agent_id: canonicalUuidSchema,
    serial_number: boundedOptionalString,
    cpu_arch: boundedOptionalString,
    primary_ip: boundedOptionalString,
    ip_addresses: z.array(z.string().trim().min(1).max(64)).max(8).optional(),
    os: boundedOptionalString,
    os_version: boundedOptionalString,
    vendor: boundedOptionalString,
    hostname: boundedOptionalString,
    observed_at: z.iso.datetime({ offset: true }),
  }),
});

export type AgentHardwareUpdatedEvent = z.infer<
  typeof agentHardwareUpdatedSchema
>;

export type HardwareMessageDisposition = 'ack' | 'term' | 'nak';

/** Parses and validates a raw JSON fleet.agent.hardware_updated message. */
export function parseAgentHardwareUpdatedMessage(
  raw: Uint8Array | string,
): AgentHardwareUpdatedEvent | null {
  const text =
    typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    return null;
  }
  const result = agentHardwareUpdatedSchema.safeParse(parsedJson);
  if (!result.success) {
    return null;
  }
  return result.data;
}

export function toAssetHardwareInfo(
  event: AgentHardwareUpdatedEvent,
): AssetHardwareInfo {
  const { data } = event;
  return {
    serialNumber: data.serial_number || null,
    cpuArch: data.cpu_arch || null,
    primaryIp: data.primary_ip || null,
    ipAddresses: [...(data.ip_addresses ?? [])],
    os: data.os || null,
    osVersion: data.os_version || null,
    vendor: data.vendor || null,
    hostname: data.hostname || null,
    observedAt: data.observed_at,
  };
}

/** Dispatches a hardware update event to AssetTopology projection and returns ack disposition. */
export async function classifyHardwareMessageAction(
  raw: Uint8Array | string,
  projection: Pick<AssetAgentProjectionCommands, 'updateHardwareByAgentId'>,
  logger?: Logger,
): Promise<HardwareMessageDisposition> {
  const event = parseAgentHardwareUpdatedMessage(raw);
  if (!event) {
    logger?.warn('Dropping malformed fleet.agent.hardware_updated message');
    return 'term';
  }
  try {
    const updated = await projection.updateHardwareByAgentId({
      agentId: event.data.agent_id,
      hardware: toAssetHardwareInfo(event),
    });
    if (!updated) {
      logger?.debug(
        `No Asset bound to agent ${event.data.agent_id} for hardware update ${event.event_id}`,
      );
    }
    return 'ack';
  } catch (error) {
    logger?.warn(
      `Retrying hardware update ${event.event_id}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 'nak';
  }
}

/**
 * Durable NATS JetStream consumer for fleet.agent.hardware_updated facts.
 */
@Injectable()
export class FleetAgentHardwareNatsConsumer
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(FleetAgentHardwareNatsConsumer.name);
  private messages: ConsumerMessages | null = null;
  private loopPromise: Promise<void> | null = null;

  constructor(
    private readonly nats: NatsJetStreamService,
    @Inject(ASSET_TOPOLOGY_AGENT_PROJECTION_PORT)
    private readonly assetAgentProjection: AssetAgentProjectionCommands,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.nats.isEnabled()) {
      return;
    }
    this.messages = await this.nats.consumeDurable({
      stream: FLEET_EVENTS_STREAM,
      durableName: 'core-backend-agent-hardware',
      filterSubject: FLEET_SUBJECT_AGENT_HARDWARE_UPDATED,
      ackWaitMs: 30_000,
      maxDeliver: 10,
    });
    const stream = this.messages;
    this.loopPromise = this.consumeLoop(stream);
  }

  private async consumeLoop(stream: ConsumerMessages): Promise<void> {
    try {
      for await (const msg of stream) {
        const action = await classifyHardwareMessageAction(
          msg.data,
          this.assetAgentProjection,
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
        `Agent hardware consumer loop exited: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.messages?.close();
    await this.loopPromise?.catch(() => undefined);
  }
}

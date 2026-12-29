import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  FLEET_EVENTS_STREAM,
  FLEET_SUBJECT_AGENT_UNINSTALLED,
  NatsJetStreamService,
} from '@platform/nats';
import type { ConsumerMessages } from 'nats';
import { z } from 'zod';
import { HandleAgentUninstalledUseCase } from '../../application/revocation/handle-agent-uninstalled.use-case';

const canonicalUuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

const agentUninstalledSchema = z.object({
  event_id: z.string().min(1).max(160),
  event_type: z.literal('fleet.agent.uninstalled'),
  schema_version: z.literal(1),
  occurred_at: z.iso.datetime({ offset: true }),
  payload: z.object({
    agent_id: canonicalUuidSchema,
    enrollment_id: canonicalUuidSchema,
    node_id: z.string().trim().max(128).optional(),
    reason: z.string().trim().min(1).max(128).default('AGENT_UNINSTALLED'),
    agent_version: z.string().trim().max(64).optional(),
    purge: z.boolean().optional(),
  }),
});

export type AgentUninstalledEvent = z.infer<typeof agentUninstalledSchema>;
export type UninstallMessageDisposition = 'ack' | 'term' | 'nak';

export function parseAgentUninstalledMessage(
  raw: Uint8Array | string,
): AgentUninstalledEvent | null {
  const text =
    typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    return null;
  }
  const result = agentUninstalledSchema.safeParse(parsedJson);
  return result.success ? result.data : null;
}

export async function classifyUninstallMessageAction(
  raw: Uint8Array | string,
  useCase: Pick<HandleAgentUninstalledUseCase, 'execute'>,
  logger?: Logger,
): Promise<UninstallMessageDisposition> {
  const event = parseAgentUninstalledMessage(raw);
  if (!event) {
    logger?.warn('Dropping malformed fleet.agent.uninstalled message');
    return 'term';
  }
  try {
    await useCase.execute({
      eventId: event.event_id,
      agentId: event.payload.agent_id,
      enrollmentId: event.payload.enrollment_id,
      ...(event.payload.node_id ? { nodeId: event.payload.node_id } : {}),
      reason: event.payload.reason,
      ...(event.payload.agent_version
        ? { agentVersion: event.payload.agent_version }
        : {}),
      ...(event.payload.purge !== undefined
        ? { purge: event.payload.purge }
        : {}),
      occurredAt: event.occurred_at,
    });
    return 'ack';
  } catch (error) {
    logger?.warn(
      `Retrying agent uninstall event ${event.event_id}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 'nak';
  }
}

/** Durable NATS JetStream consumer for Fleet-initiated `fleet.agent.uninstalled` events. */
@Injectable()
export class FleetAgentUninstallNatsConsumer
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(FleetAgentUninstallNatsConsumer.name);
  private messages: ConsumerMessages | null = null;
  private loopPromise: Promise<void> | null = null;

  constructor(
    private readonly nats: NatsJetStreamService,
    private readonly useCase: HandleAgentUninstalledUseCase,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.nats.isEnabled()) {
      return;
    }
    this.messages = await this.nats.consumeDurable({
      stream: FLEET_EVENTS_STREAM,
      durableName: 'core-backend-agent-uninstall',
      filterSubject: FLEET_SUBJECT_AGENT_UNINSTALLED,
      ackWaitMs: 30_000,
      maxDeliver: 10,
    });
    this.loopPromise = this.consumeLoop(this.messages);
  }

  private async consumeLoop(stream: ConsumerMessages): Promise<void> {
    try {
      for await (const msg of stream) {
        const action = await classifyUninstallMessageAction(
          msg.data,
          this.useCase,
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
        `Agent uninstall consumer loop exited: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.messages?.close();
    await this.loopPromise?.catch(() => undefined);
  }
}

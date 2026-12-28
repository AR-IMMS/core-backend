import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  FLEET_EVENTS_STREAM,
  FLEET_SUBJECT_DEPLOYMENT_UPDATED,
  FLEET_SUBJECT_OPERATION_UPDATED,
  NatsJetStreamService,
} from '@platform/nats';
import {
  REALTIME_EVENT_PUBLISHER_PORT,
  type PlatformRealtimePublisherPort,
  type RealtimeTopic,
} from '@platform/realtime';
import type { ConsumerMessages } from 'nats';
import { randomUUID } from 'node:crypto';

interface FleetRealtimeMessage {
  readonly event_id?: string;
  readonly event_type?: string;
  readonly occurred_at?: string;
  readonly deployment_id?: string;
  readonly operation_id?: string;
  readonly agent_id?: string;
  readonly data?: Record<string, unknown>;
}

/**
 * Bridges fleet-manager progress events (`fleet.deployment.updated` and
 * `fleet.operation.updated`) from `FLEET_EVENTS` onto the unified
 * `PLATFORM_REALTIME` SSE bus.
 */
@Injectable()
export class FleetRealtimeBridgeConsumer
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(FleetRealtimeBridgeConsumer.name);
  private deploymentMessages: ConsumerMessages | null = null;
  private operationMessages: ConsumerMessages | null = null;
  private loops: Promise<void>[] = [];

  constructor(
    private readonly nats: NatsJetStreamService,
    @Optional()
    @Inject(REALTIME_EVENT_PUBLISHER_PORT)
    private readonly realtime?: PlatformRealtimePublisherPort,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.nats.isEnabled() || !this.realtime) {
      return;
    }
    this.deploymentMessages = await this.nats.consumeDurable({
      stream: FLEET_EVENTS_STREAM,
      durableName: 'core-backend-realtime-deployments',
      filterSubject: FLEET_SUBJECT_DEPLOYMENT_UPDATED,
      ackWaitMs: 15_000,
      maxDeliver: 5,
    });
    this.operationMessages = await this.nats.consumeDurable({
      stream: FLEET_EVENTS_STREAM,
      durableName: 'core-backend-realtime-operations',
      filterSubject: FLEET_SUBJECT_OPERATION_UPDATED,
      ackWaitMs: 15_000,
      maxDeliver: 5,
    });
    this.loops = [
      this.consumeLoop(this.deploymentMessages, 'fleet.deployments'),
      this.consumeLoop(this.operationMessages, 'fleet.operations'),
    ];
  }

  private async consumeLoop(
    stream: ConsumerMessages,
    topic: RealtimeTopic,
  ): Promise<void> {
    try {
      for await (const msg of stream) {
        try {
          const parsed = JSON.parse(
            Buffer.from(msg.data).toString('utf8'),
          ) as FleetRealtimeMessage;
          const payload = parsed.data ?? parsed;
          const entityId =
            parsed.deployment_id ??
            parsed.operation_id ??
            (typeof payload === 'object' && payload !== null
              ? (((payload as Record<string, unknown>).deployment_id as
                  string | undefined) ??
                ((payload as Record<string, unknown>).operation_id as
                  string | undefined))
              : undefined);
          await this.realtime!.publish({
            event_id: parsed.event_id ?? `fleet-${randomUUID()}`,
            topic,
            type:
              parsed.event_type ??
              (topic === 'fleet.deployments'
                ? FLEET_SUBJECT_DEPLOYMENT_UPDATED
                : FLEET_SUBJECT_OPERATION_UPDATED),
            occurred_at: parsed.occurred_at ?? new Date().toISOString(),
            entity_id: entityId,
            payload: payload as Record<string, unknown>,
          });
          msg.ack();
        } catch (error) {
          this.logger.warn(
            `Failed to bridge ${msg.subject} to realtime SSE: ${error instanceof Error ? error.message : String(error)}`,
          );
          msg.nak(3_000);
        }
      }
    } catch (error) {
      this.logger.warn(
        `Fleet realtime bridge loop (${topic}) exited: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([
      this.deploymentMessages?.close(),
      this.operationMessages?.close(),
    ]);
    await Promise.all(this.loops.map((p) => p.catch(() => undefined)));
  }
}

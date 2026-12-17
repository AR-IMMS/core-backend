import {
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  FLEET_EVENTS_STREAM,
  FLEET_SUBJECT_AUDIT_WILD,
  NatsJetStreamService,
} from '@platform/nats';
import type { ConsumerMessages } from 'nats';
import { z } from 'zod';
import { FLEET_AUDIT_PRODUCER } from '@modules/agent-management/contracts';
import type { AuditRecordStorePort } from '../../application/ports/audit-record-store.port';
import type { AuditRecord } from '../../domain/audit-record';

const natsFleetAuditSchema = z.object({
  event_id: z.string().min(1).max(160),
  event_type: z.string().min(1).max(128).optional(),
  occurred_at: z.string().datetime({ offset: true }),
  producer: z.string().min(1).max(64).optional(),
  actor_id: z.string().min(1).max(128).optional(),
  actor_type: z.string().min(1).max(64).optional(),
  action: z.string().min(1).max(128),
  resource_type: z.string().min(1).max(128),
  resource_id: z.string().min(1).max(256),
  outcome: z.string().min(1).max(64).optional(),
  details: z.record(z.string(), z.string()).optional(),
});

/** Parses one Fleet Manager JetStream JSON audit payload into a durable AuditRecord. */
export function parseFleetNatsAuditMessage(
  raw: Uint8Array | string,
): AuditRecord | null {
  const text =
    typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    return null;
  }
  const result = natsFleetAuditSchema.safeParse(parsedJson);
  if (!result.success) {
    return null;
  }
  const evt = result.data;
  const occurredAt = new Date(evt.occurred_at);
  if (Number.isNaN(occurredAt.getTime())) {
    return null;
  }
  const changes = Object.entries(evt.details ?? {}).map(([field, value]) => ({
    field,
    after: value,
  }));
  if (evt.outcome) {
    changes.push({ field: 'outcome', after: evt.outcome });
  }
  return {
    eventId: evt.event_id,
    eventType: evt.event_type ?? 'audit.fact',
    eventVersion: 2,
    producer: evt.producer ?? FLEET_AUDIT_PRODUCER,
    actor: {
      type: evt.actor_type ?? 'system',
      id: evt.actor_id ?? 'fleet-manager',
    },
    action: evt.action,
    resource: {
      type: evt.resource_type,
      id: evt.resource_id,
    },
    occurredAt,
    context: {},
    changes,
  };
}

/** Durable NATS JetStream consumer subscribing to centralized `fleet.audit.>` events. */
@Injectable()
export class FleetAuditNatsConsumer
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(FleetAuditNatsConsumer.name);
  private messages: ConsumerMessages | null = null;
  private loopPromise: Promise<void> | null = null;

  constructor(
    @Optional() private readonly nats: NatsJetStreamService | undefined,
    private readonly store: AuditRecordStorePort,
  ) {}

  async handleRawMessage(
    raw: Uint8Array | string,
  ): Promise<'ack' | 'term' | 'nak'> {
    const record = parseFleetNatsAuditMessage(raw);
    if (!record) {
      this.logger.warn('Dropping malformed fleet.audit.> message');
      return 'term';
    }
    try {
      await this.store.appendIfAbsent(record);
      return 'ack';
    } catch (error) {
      this.logger.warn(
        `Retrying fleet.audit.> event ${record.eventId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 'nak';
    }
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.nats || !this.nats.isEnabled()) {
      return;
    }
    this.messages = await this.nats.consumeDurable({
      stream: FLEET_EVENTS_STREAM,
      durableName: 'core-backend-fleet-audit',
      filterSubject: FLEET_SUBJECT_AUDIT_WILD,
      ackWaitMs: 30_000,
      maxDeliver: 10,
    });
    const stream = this.messages;
    this.loopPromise = this.consumeLoop(stream);
  }

  private async consumeLoop(stream: ConsumerMessages): Promise<void> {
    try {
      for await (const msg of stream) {
        const action = await this.handleRawMessage(msg.data);
        if (action === 'ack') msg.ack();
        else if (action === 'term') msg.term();
        else msg.nak(5_000);
      }
    } catch (error) {
      this.logger.warn(
        `Fleet audit consumer loop exited: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    const stream = this.messages;
    this.messages = null;
    if (stream) {
      try {
        await stream.close();
      } catch {
        // Expected on shutdown.
      }
    }
    if (this.loopPromise) {
      await this.loopPromise.catch(() => undefined);
      this.loopPromise = null;
    }
  }
}

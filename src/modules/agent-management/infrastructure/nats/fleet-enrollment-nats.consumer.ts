import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  FLEET_EVENTS_STREAM,
  FLEET_SUBJECT_ENROLLMENT_COMPLETED,
  NatsJetStreamService,
} from '@platform/nats';
import type { ConsumerMessages } from 'nats';
import { z } from 'zod';
import type { EnrollmentCompletedEvent } from '../../application/enrollment/enrollment-completed.event';
import { HandleEnrollmentCompletedUseCase } from '../../application/enrollment/handle-enrollment-completed.use-case';
import { FleetConflictError } from '../../application/ports/fleet/fleet-errors';

const idSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

const canonicalUuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

const enrollmentCompletedSchema = z.object({
  event_id: z.string().min(1).max(160),
  event_type: z.literal('fleet.enrollment.completed'),
  schema_version: z.literal(2),
  occurred_at: z.iso.datetime({ offset: true }),
  data: z.object({
    operation_id: z.string().max(128).optional(),
    invitation_id: idSchema,
    installation_id: canonicalUuidSchema,
    node_id: idSchema,
    fleet_binding_id: canonicalUuidSchema,
  }),
});

export type EnrollmentMessageDisposition = 'ack' | 'term' | 'nak';

/** Parses and validates a raw JSON fleet.enrollment.completed message. */
export function parseEnrollmentCompletedMessage(
  raw: Uint8Array | string,
): EnrollmentCompletedEvent | null {
  const text =
    typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    return null;
  }
  const result = enrollmentCompletedSchema.safeParse(parsedJson);
  if (!result.success) {
    return null;
  }
  if (result.data.event_id !== `enrollment:${result.data.data.invitation_id}`) {
    return null;
  }
  return result.data;
}

/** Dispatches an enrollment event message and returns its JetStream ack disposition. */
export async function classifyEnrollmentMessageAction(
  raw: Uint8Array | string,
  useCase: Pick<HandleEnrollmentCompletedUseCase, 'executeEvent'>,
  logger?: Logger,
): Promise<EnrollmentMessageDisposition> {
  const event = parseEnrollmentCompletedMessage(raw);
  if (!event) {
    logger?.warn('Dropping malformed fleet.enrollment.completed message');
    return 'term';
  }
  try {
    await useCase.executeEvent(event);
    return 'ack';
  } catch (error) {
    if (
      error instanceof FleetConflictError &&
      error.code === 'FLEET_EVENT_IDENTITY_MISMATCH'
    ) {
      logger?.warn(
        `Terminating enrollment event ${event.event_id}: ${error.code}`,
      );
      return 'term';
    }
    logger?.warn(
      `Retrying enrollment event ${event.event_id}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 'nak';
  }
}

/**
 * Durable NATS JetStream consumer for fleet.enrollment.completed facts.
 */
@Injectable()
export class FleetEnrollmentNatsConsumer
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(FleetEnrollmentNatsConsumer.name);
  private messages: ConsumerMessages | null = null;
  private loopPromise: Promise<void> | null = null;

  constructor(
    private readonly nats: NatsJetStreamService,
    private readonly handleEnrollment: HandleEnrollmentCompletedUseCase,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.nats.isEnabled()) {
      return;
    }
    this.messages = await this.nats.consumeDurable({
      stream: FLEET_EVENTS_STREAM,
      durableName: 'core-backend-enrollment',
      filterSubject: FLEET_SUBJECT_ENROLLMENT_COMPLETED,
      ackWaitMs: 30_000,
      maxDeliver: 10,
    });
    const stream = this.messages;
    this.loopPromise = this.consumeLoop(stream);
  }

  private async consumeLoop(stream: ConsumerMessages): Promise<void> {
    try {
      for await (const msg of stream) {
        const action = await classifyEnrollmentMessageAction(
          msg.data,
          this.handleEnrollment,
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
        `Enrollment consumer loop exited: ${error instanceof Error ? error.message : String(error)}`,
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

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as restate from '@restatedev/restate-sdk';
import {
  RestateHandler,
  type RestateDefinitionProvider,
} from '@platform/orchestration';
import {
  HandleEnrollmentCompletedUseCase,
  type HandleEnrollmentCompletedOutcome,
} from '../../application/enrollment/handle-enrollment-completed.use-case';
import type { EnrollmentCompletedEvent } from '../../application/enrollment/enrollment-completed.event';
import { FleetConflictError } from '../../application/ports/fleet/fleet-errors';
import { decodeEnrollmentEvent } from './enrollment-event-envelope';

const NAME = 'FleetEnrollmentEvents';
type EventContract = {
  onEnrollmentCompleted(
    ctx: restate.Context,
    event: EnrollmentCompletedEvent,
  ): Promise<HandleEnrollmentCompletedOutcome>;
};

/** Private event consumer: business reads and writes are durable steps. */
@RestateHandler()
@Injectable()
export class EnrollmentEventHandler implements RestateDefinitionProvider {
  constructor(
    private readonly handleEnrollment: HandleEnrollmentCompletedUseCase,
  ) {}

  getDefinition() {
    return restate.service({
      name: NAME,
      options: { ingressPrivate: true },
      handlers: {
        onEnrollmentCompleted: (
          ctx: restate.Context,
          event: EnrollmentCompletedEvent,
        ) =>
          ctx.run('handle-enrollment-completed', () =>
            handleEnrollmentEvent(this.handleEnrollment, event),
          ),
      },
    });
  }
}

/** Verify the producing service before acknowledging a durable native send. */
@RestateHandler()
@Injectable()
export class EnrollmentEventIngress implements RestateDefinitionProvider {
  constructor(private readonly config: ConfigService) {}

  getDefinition() {
    return restate.service({
      name: 'FleetEnrollmentEventIngress',
      handlers: {
        accept: (ctx: restate.Context, input: unknown) =>
          this.accept(ctx, input),
      },
    });
  }

  async accept(ctx: restate.Context, input: unknown) {
    const event = await ctx.run('authenticate-enrollment-event', () =>
      decodeEnrollmentEvent(
        input,
        this.config.get<string>('FLEET_ENROLLMENT_EVENT_KEY'),
      ),
    );
    if (!event)
      throw new restate.TerminalError('INVALID_ENROLLMENT_EVENT', {
        errorCode: 403,
      });
    const send = ctx
      .serviceSendClient<EventContract>({ name: NAME })
      .onEnrollmentCompleted(event);
    return {
      accepted: true,
      eventId: event.event_id,
      invocationId: await send.invocationId,
    };
  }
}

/** Only authoritative immutable identity mismatches are terminal. */
export async function handleEnrollmentEvent(
  useCase: Pick<HandleEnrollmentCompletedUseCase, 'executeEvent'>,
  event: EnrollmentCompletedEvent,
) {
  try {
    return await useCase.executeEvent(event);
  } catch (error) {
    if (
      error instanceof FleetConflictError &&
      error.code === 'FLEET_EVENT_IDENTITY_MISMATCH'
    )
      throw new restate.TerminalError('FLEET_EVENT_IDENTITY_MISMATCH', {
        errorCode: 409,
      });
    throw error;
  }
}

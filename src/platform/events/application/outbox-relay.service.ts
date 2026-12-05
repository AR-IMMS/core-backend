import type { EventConsumerDispatchPort } from './ports/event-consumer.port';
import type {
  OutboxDeliveryPort,
  RetryableDeliveryFailure,
} from './ports/outbox-delivery.port';

const BASE_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 5 * 60 * 1_000;

/** Counters returned from one call to `OutboxRelayService.runOnce`. */
export interface OutboxRelayRunResult {
  /** Number of delivery claims handled by this run. */
  readonly claimed: number;
  /** Number of claims acknowledged as delivered. */
  readonly delivered: number;
  /** Number of consumer failures, including failures moved to terminal state. */
  readonly failed: number;
}

/**
 * Delivers a bounded batch for each registered consumer. Consumers without a
 * retry policy use exponential delays starting at one second and capped at
 * five minutes. Policy-bound consumers use their configured delays and move
 * to a terminal failed state after their final attempt. Failed acknowledgements
 * remain claimed until their lease expires for at-least-once redelivery.
 */
export class OutboxRelayService {
  /**
   * @param outbox Persistence adapter for claiming and acknowledging delivery.
   * @param dispatch Registry that invokes the selected consumer.
   * @param batchSize Maximum claims fetched per registered consumer per run.
   * @default batchSize 100
   * @example `new OutboxRelayService(outbox, dispatch)`
   */
  constructor(
    private readonly outbox: OutboxDeliveryPort,
    private readonly dispatch: EventConsumerDispatchPort,
    private readonly batchSize = 100,
  ) {
    if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
      throw new RangeError('Relay batch size must be a positive safe integer');
    }
  }

  /**
   * Processes one bounded relay pass; the host must schedule subsequent calls.
   * @param now Eligibility time used consistently throughout this pass.
   * @returns Counts of claims, successful deliveries and retryable failures.
   * @default now new Date()
   * @example `await relay.runOnce()`
   */
  async runOnce(now: Date = new Date()): Promise<OutboxRelayRunResult> {
    const result = { claimed: 0, delivered: 0, failed: 0 };

    for (const consumer of this.dispatch.registrations()) {
      const claims = await this.outbox.claimEligibleDeliveries({
        now,
        limit: this.batchSize,
        consumerId: consumer.consumerId,
        subscriptions: consumer.subscriptions,
      });
      result.claimed += claims.length;

      for (const claim of claims) {
        try {
          await this.dispatch.dispatch(consumer.consumerId, claim.fact);
        } catch (error) {
          if (
            consumer.retryPolicy &&
            claim.attemptCount >= consumer.retryPolicy.maxAttempts
          ) {
            await this.outbox.markFailed(claim, {
              failedAt: now,
              errorCode: safeErrorCode(error),
            });
          } else {
            const failure = this.retryableFailure(
              claim.attemptCount,
              now,
              consumer.retryPolicy?.retryDelaysMs,
            );
            await this.outbox.markRetryableFailure(claim, failure);
          }
          result.failed += 1;
          continue;
        }

        await this.outbox.markDelivered(claim, now);
        result.delivered += 1;
      }
    }

    return result;
  }

  private retryableFailure(
    attemptCount: number,
    failedAt: Date,
    retryDelaysMs?: readonly number[],
  ): RetryableDeliveryFailure {
    const backoffExponent = Math.max(0, attemptCount - 1);
    const delayMs =
      retryDelaysMs?.[attemptCount - 1] ??
      Math.min(BASE_RETRY_DELAY_MS * 2 ** backoffExponent, MAX_RETRY_DELAY_MS);

    return {
      failedAt,
      nextAttemptAt: new Date(failedAt.getTime() + delayMs),
    };
  }
}

function safeErrorCode(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)
  ) {
    return error.code;
  }
  return 'DELIVERY_FAILED';
}

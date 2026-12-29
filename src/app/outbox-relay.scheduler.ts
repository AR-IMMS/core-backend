import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { OutboxRelayService } from '@platform/events';

/** Polls the existing platform relay with adaptive idle backoff. */
@Injectable()
export class OutboxRelayScheduler
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private static readonly minIntervalMs = 1_000;
  private static readonly maxIdleIntervalMs = 5_000;
  private readonly logger = new Logger(OutboxRelayScheduler.name);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: Promise<void> | undefined;
  private currentIntervalMs = OutboxRelayScheduler.minIntervalMs;
  private stopped = false;

  constructor(private readonly relay: OutboxRelayService) {}

  onApplicationBootstrap(): void {
    if (this.timer || this.inFlight) return;

    this.stopped = false;
    this.currentIntervalMs = OutboxRelayScheduler.minIntervalMs;
    void this.runOnce();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  private runOnce(): Promise<void> {
    if (this.inFlight) return this.inFlight;

    const run = this.runSafely();
    this.inFlight = run;
    void run.finally(() => {
      if (this.inFlight === run) this.inFlight = undefined;
    });
    return run;
  }

  private async runSafely(): Promise<void> {
    try {
      const result = await this.relay.runOnce();
      if (result.claimed > 0) {
        this.currentIntervalMs = OutboxRelayScheduler.minIntervalMs;
      } else {
        this.currentIntervalMs = Math.min(
          this.currentIntervalMs * 2,
          OutboxRelayScheduler.maxIdleIntervalMs,
        );
      }
      if (result.failed > 0) {
        this.logger.warn(
          `Outbox relay pass completed with ${result.failed} failed delivery attempt(s)`,
        );
        for (const failure of result.failures ?? []) {
          this.logger.warn(
            `Outbox delivery failure consumer=${failure.consumerId} eventType=${failure.eventType} factId=${failure.factId} attempt=${failure.attemptCount} code=${failure.errorCode} errorName=${failure.errorName} terminal=${failure.terminal}`,
          );
        }
      } else if (result.claimed > 0) {
        this.logger.log(
          `Outbox relay delivered ${result.delivered} of ${result.claimed} claimed fact(s)`,
        );
      }
    } catch (error) {
      this.currentIntervalMs = Math.min(
        this.currentIntervalMs * 2,
        OutboxRelayScheduler.maxIdleIntervalMs,
      );
      const message = error instanceof Error ? error.message : String(error);
      const stack = error instanceof Error ? error.stack : undefined;
      this.logger.error(`Outbox relay pass failed: ${message}`, stack);
    } finally {
      if (!this.stopped) {
        this.timer = setTimeout(() => {
          this.timer = undefined;
          void this.runOnce();
        }, this.currentIntervalMs);
      }
    }
  }
}

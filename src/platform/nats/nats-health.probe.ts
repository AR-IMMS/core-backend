import { Injectable } from '@nestjs/common';
import type { InfrastructureHealthProbe } from '@platform/health/domain/ports/infrastructure-health-probe';
import { NatsJetStreamService } from './nats-jetstream.service';

/**
 * Checks NATS JetStream connectivity when NATS_URL is configured.
 */
@Injectable()
export class NatsHealthProbe implements InfrastructureHealthProbe {
  readonly key = 'nats';

  constructor(private readonly nats: NatsJetStreamService) {}

  async check(signal: AbortSignal): Promise<void> {
    await this.nats.ping(signal);
  }
}

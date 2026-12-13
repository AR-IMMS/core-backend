import { Global, Module } from '@nestjs/common';
import { NatsHealthProbe } from './nats-health.probe';
import { NatsJetStreamService } from './nats-jetstream.service';

/**
 * Provides global NATS JetStream connectivity and readiness probing.
 */
@Global()
@Module({
  providers: [NatsJetStreamService, NatsHealthProbe],
  exports: [NatsJetStreamService, NatsHealthProbe],
})
export class PlatformNatsModule {}

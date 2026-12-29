import { Global, Module } from '@nestjs/common';
import { PlatformNatsModule } from '@platform/nats';
import { REALTIME_EVENT_PUBLISHER_PORT } from './realtime.contracts';
import { RealtimeEventBusService } from './realtime-event-bus.service';

@Global()
@Module({
  imports: [PlatformNatsModule],
  providers: [
    RealtimeEventBusService,
    {
      provide: REALTIME_EVENT_PUBLISHER_PORT,
      useExisting: RealtimeEventBusService,
    },
  ],
  exports: [RealtimeEventBusService, REALTIME_EVENT_PUBLISHER_PORT],
})
export class PlatformRealtimeModule {}

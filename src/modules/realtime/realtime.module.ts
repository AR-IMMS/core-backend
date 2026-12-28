import { Module } from '@nestjs/common';
import { IamModule } from '@modules/iam/iam.module';
import { PlatformRealtimeModule } from '@platform/realtime';
import { RealtimeController } from './presentation/realtime.controller';

@Module({
  imports: [IamModule, PlatformRealtimeModule],
  controllers: [RealtimeController],
})
export class RealtimeModule {}

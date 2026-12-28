import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { IamModule } from '@modules/iam/iam.module';
import { PlatformConfigModule } from '@platform/config';
import { EmailModule } from '@platform/email';
import { NotificationChannelUseCases } from './application/notification-channel.use-cases';
import { NotificationDispatchConsumer } from './application/notification-dispatch.consumer';
import { NOTIFICATION_ADAPTERS } from './application/ports/notification-channel-adapter.port';
import { NOTIFICATION_STORE } from './application/ports/notification-store.port';
import { EmailNotificationAdapter } from './infrastructure/adapters/email-notification.adapter';
import { TelegramNotificationAdapter } from './infrastructure/adapters/telegram-notification.adapter';
import { MongoNotificationStore } from './infrastructure/mongodb/mongo-notification.store';
import {
  NOTIFICATION_CHANNEL_MODEL,
  NOTIFICATION_DELIVERY_MODEL,
  NotificationChannelSchema,
  NotificationDeliverySchema,
} from './infrastructure/mongodb/notification.schema';
import { NotificationChannelsController } from './presentation/notification-channels.controller';

@Module({
  imports: [
    PlatformConfigModule,
    EmailModule,
    IamModule,
    MongooseModule.forFeature([
      { name: NOTIFICATION_CHANNEL_MODEL, schema: NotificationChannelSchema },
      { name: NOTIFICATION_DELIVERY_MODEL, schema: NotificationDeliverySchema },
    ]),
  ],
  controllers: [NotificationChannelsController],
  providers: [
    MongoNotificationStore,
    { provide: NOTIFICATION_STORE, useExisting: MongoNotificationStore },
    EmailNotificationAdapter,
    TelegramNotificationAdapter,
    {
      provide: NOTIFICATION_ADAPTERS,
      useFactory: (
        email: EmailNotificationAdapter,
        telegram: TelegramNotificationAdapter,
      ) => [email, telegram],
      inject: [EmailNotificationAdapter, TelegramNotificationAdapter],
    },
    NotificationDispatchConsumer,
    NotificationChannelUseCases,
  ],
  exports: [NotificationDispatchConsumer],
})
export class NotificationsModule {}

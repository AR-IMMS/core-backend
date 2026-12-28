import type {
  NotificationChannel,
  NotificationDeliveryRecord,
} from '../../domain/notification-channel';

export const NOTIFICATION_STORE = Symbol('NOTIFICATION_STORE');

export interface NotificationStorePort {
  listChannels(): Promise<readonly NotificationChannel[]>;
  listEnabledChannels(): Promise<readonly NotificationChannel[]>;
  getChannel(channelId: string): Promise<NotificationChannel | null>;
  createChannel(channel: NotificationChannel): Promise<NotificationChannel>;
  updateChannel(channel: NotificationChannel): Promise<NotificationChannel>;
  deleteChannel(channelId: string): Promise<boolean>;
  tryRecordDelivery(
    record: NotificationDeliveryRecord,
  ): Promise<{ readonly reserved: boolean }>;
  finalizeDelivery(
    deliveryId: string,
    update: {
      readonly status: NotificationDeliveryRecord['status'];
      readonly errorCode: string | null;
      readonly providerMessageId: string | null;
    },
  ): Promise<void>;
  listDeliveries(limit: number): Promise<readonly NotificationDeliveryRecord[]>;
}

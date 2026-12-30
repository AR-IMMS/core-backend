import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { NotificationStorePort } from '../../application/ports/notification-store.port';
import type {
  NotificationChannel,
  NotificationDeliveryRecord,
} from '../../domain/notification-channel';
import {
  NOTIFICATION_CHANNEL_MODEL,
  NOTIFICATION_DELIVERY_MODEL,
  type NotificationChannelEntry,
  type NotificationDeliveryEntry,
} from './notification.schema';

@Injectable()
export class MongoNotificationStore implements NotificationStorePort {
  constructor(
    @InjectModel(NOTIFICATION_CHANNEL_MODEL)
    private readonly channels: Model<NotificationChannelEntry>,
    @InjectModel(NOTIFICATION_DELIVERY_MODEL)
    private readonly deliveries: Model<NotificationDeliveryEntry>,
  ) {}

  async listChannels(): Promise<readonly NotificationChannel[]> {
    const docs = await this.channels
      .find()
      .sort({ createdAt: -1 })
      .lean<NotificationChannelEntry[]>()
      .exec();
    return docs.map(toChannelDomain);
  }

  async listEnabledChannels(): Promise<readonly NotificationChannel[]> {
    const docs = await this.channels
      .find({ enabled: true })
      .lean<NotificationChannelEntry[]>()
      .exec();
    return docs.map(toChannelDomain);
  }

  async getChannel(channelId: string): Promise<NotificationChannel | null> {
    const doc = await this.channels
      .findOne({ channelId })
      .lean<NotificationChannelEntry>()
      .exec();
    return doc ? toChannelDomain(doc) : null;
  }

  async createChannel(
    channel: NotificationChannel,
  ): Promise<NotificationChannel> {
    await this.channels.create({
      channelId: channel.channelId,
      name: channel.name,
      type: channel.type,
      enabled: channel.enabled,
      recipients: {
        emails: [...channel.recipients.emails],
        telegramChatIds: [...channel.recipients.telegramChatIds],
        roleTargets: [...channel.recipients.roleTargets],
      },
      routing: {
        eventTypes: [...channel.routing.eventTypes],
        minSeverity: channel.routing.minSeverity,
        siteIds: [...channel.routing.siteIds],
      },
      cooldownSeconds: channel.cooldownSeconds,
      createdBy: channel.createdBy,
      createdAt: channel.createdAt,
      updatedAt: channel.updatedAt,
    });
    return channel;
  }

  async updateChannel(
    channel: NotificationChannel,
  ): Promise<NotificationChannel> {
    await this.channels
      .updateOne(
        { channelId: channel.channelId },
        {
          $set: {
            name: channel.name,
            enabled: channel.enabled,
            recipients: {
              emails: [...channel.recipients.emails],
              telegramChatIds: [...channel.recipients.telegramChatIds],
              roleTargets: [...channel.recipients.roleTargets],
            },
            routing: {
              eventTypes: [...channel.routing.eventTypes],
              minSeverity: channel.routing.minSeverity,
              siteIds: [...channel.routing.siteIds],
            },
            cooldownSeconds: channel.cooldownSeconds,
            updatedAt: channel.updatedAt,
          },
        },
      )
      .exec();
    return channel;
  }

  async deleteChannel(channelId: string): Promise<boolean> {
    const result = await this.channels.deleteOne({ channelId }).exec();
    return (result.deletedCount ?? 0) > 0;
  }

  async tryRecordDelivery(
    record: NotificationDeliveryRecord,
  ): Promise<{ readonly reserved: boolean }> {
    try {
      await this.deliveries.create({
        deliveryId: record.deliveryId,
        dedupKey: record.dedupKey,
        channelId: record.channelId,
        channelType: record.channelType,
        eventType: record.eventType,
        incidentId: record.incidentId,
        severity: record.severity,
        status: record.status,
        errorCode: record.errorCode,
        providerMessageId: record.providerMessageId,
        sentAt: record.sentAt,
        expiresAt: record.expiresAt,
      });
      return { reserved: true };
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        return { reserved: false };
      }
      throw error;
    }
  }

  async finalizeDelivery(
    deliveryId: string,
    update: {
      readonly status: NotificationDeliveryRecord['status'];
      readonly errorCode: string | null;
      readonly providerMessageId: string | null;
    },
  ): Promise<void> {
    await this.deliveries
      .updateOne(
        { deliveryId },
        {
          $set: {
            status: update.status,
            errorCode: update.errorCode,
            providerMessageId: update.providerMessageId,
          },
        },
      )
      .exec();
  }

  async listDeliveries(
    limit: number,
  ): Promise<readonly NotificationDeliveryRecord[]> {
    const clamped = Math.max(1, Math.min(200, Math.trunc(limit)));
    const docs = await this.deliveries
      .find()
      .sort({ sentAt: -1 })
      .limit(clamped)
      .lean<NotificationDeliveryEntry[]>()
      .exec();
    return docs.map(toDeliveryDomain);
  }
}

function toChannelDomain(doc: NotificationChannelEntry): NotificationChannel {
  return {
    channelId: doc.channelId,
    name: doc.name,
    type: doc.type,
    enabled: doc.enabled,
    recipients: {
      emails: [...(doc.recipients?.emails ?? [])],
      telegramChatIds: [...(doc.recipients?.telegramChatIds ?? [])],
      roleTargets: [...(doc.recipients?.roleTargets ?? [])],
    },
    routing: {
      eventTypes: [...(doc.routing?.eventTypes ?? [])],
      minSeverity: doc.routing?.minSeverity ?? 'HIGH',
      siteIds: [...(doc.routing?.siteIds ?? [])],
    },
    cooldownSeconds: doc.cooldownSeconds,
    createdBy: doc.createdBy,
    createdAt: new Date(doc.createdAt),
    updatedAt: new Date(doc.updatedAt),
  };
}

function toDeliveryDomain(
  doc: NotificationDeliveryEntry,
): NotificationDeliveryRecord {
  return {
    deliveryId: doc.deliveryId,
    dedupKey: doc.dedupKey ?? null,
    channelId: doc.channelId,
    channelType: doc.channelType,
    eventType: doc.eventType,
    incidentId: doc.incidentId ?? null,
    severity: doc.severity,
    status: doc.status,
    errorCode: doc.errorCode ?? null,
    providerMessageId: doc.providerMessageId ?? null,
    sentAt: new Date(doc.sentAt),
    expiresAt: new Date(doc.expiresAt),
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

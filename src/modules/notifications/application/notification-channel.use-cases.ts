import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { RoleCode } from '@modules/iam';
import { randomUUID } from 'node:crypto';
import type {
  NotificationChannel,
  NotificationChannelType,
  NotificationDeliveryRecord,
  NotificationSeverity,
} from '../domain/notification-channel';
import { NotificationDispatchConsumer } from './notification-dispatch.consumer';
import {
  NOTIFICATION_STORE,
  type NotificationStorePort,
} from './ports/notification-store.port';

export interface CreateNotificationChannelInput {
  readonly name: string;
  readonly type: NotificationChannelType;
  readonly enabled: boolean;
  readonly recipients: {
    readonly emails?: readonly string[];
    readonly telegramChatIds?: readonly string[];
    readonly roleTargets?: readonly RoleCode[];
  };
  readonly routing: {
    readonly eventTypes?: readonly string[];
    readonly minSeverity?: NotificationSeverity;
    readonly siteIds?: readonly string[];
  };
  readonly cooldownSeconds?: number;
  readonly actorId: string;
}

export interface UpdateNotificationChannelInput {
  readonly channelId: string;
  readonly name?: string;
  readonly enabled?: boolean;
  readonly recipients?: {
    readonly emails?: readonly string[];
    readonly telegramChatIds?: readonly string[];
    readonly roleTargets?: readonly RoleCode[];
  };
  readonly routing?: {
    readonly eventTypes?: readonly string[];
    readonly minSeverity?: NotificationSeverity;
    readonly siteIds?: readonly string[];
  };
  readonly cooldownSeconds?: number;
}

@Injectable()
export class NotificationChannelUseCases {
  constructor(
    @Inject(NOTIFICATION_STORE)
    private readonly store: NotificationStorePort,
    private readonly dispatcher: NotificationDispatchConsumer,
  ) {}

  listChannels(): Promise<readonly NotificationChannel[]> {
    return this.store.listChannels();
  }

  async createChannel(
    input: CreateNotificationChannelInput,
  ): Promise<NotificationChannel> {
    const now = new Date();
    const channel: NotificationChannel = {
      channelId: `nch-${randomUUID()}`,
      name: input.name.trim(),
      type: input.type,
      enabled: input.enabled,
      recipients: {
        emails: dedupeStrings(input.recipients.emails),
        telegramChatIds: dedupeStrings(input.recipients.telegramChatIds),
        roleTargets: [...new Set(input.recipients.roleTargets ?? [])],
      },
      routing: {
        eventTypes: dedupeStrings(input.routing.eventTypes),
        minSeverity: input.routing.minSeverity ?? 'HIGH',
        siteIds: dedupeStrings(input.routing.siteIds),
      },
      cooldownSeconds: input.cooldownSeconds ?? 900,
      createdBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    return this.store.createChannel(channel);
  }

  async updateChannel(
    input: UpdateNotificationChannelInput,
  ): Promise<NotificationChannel> {
    const existing = await this.store.getChannel(input.channelId);
    if (!existing) {
      throw new NotFoundException(
        `Notification channel "${input.channelId}" was not found`,
      );
    }
    const updated: NotificationChannel = {
      ...existing,
      name: input.name !== undefined ? input.name.trim() : existing.name,
      enabled: input.enabled ?? existing.enabled,
      recipients: input.recipients
        ? {
            emails:
              input.recipients.emails !== undefined
                ? dedupeStrings(input.recipients.emails)
                : existing.recipients.emails,
            telegramChatIds:
              input.recipients.telegramChatIds !== undefined
                ? dedupeStrings(input.recipients.telegramChatIds)
                : existing.recipients.telegramChatIds,
            roleTargets:
              input.recipients.roleTargets !== undefined
                ? [...new Set(input.recipients.roleTargets)]
                : existing.recipients.roleTargets,
          }
        : existing.recipients,
      routing: input.routing
        ? {
            eventTypes:
              input.routing.eventTypes !== undefined
                ? dedupeStrings(input.routing.eventTypes)
                : existing.routing.eventTypes,
            minSeverity:
              input.routing.minSeverity ?? existing.routing.minSeverity,
            siteIds:
              input.routing.siteIds !== undefined
                ? dedupeStrings(input.routing.siteIds)
                : existing.routing.siteIds,
          }
        : existing.routing,
      cooldownSeconds: input.cooldownSeconds ?? existing.cooldownSeconds,
      updatedAt: new Date(),
    };
    return this.store.updateChannel(updated);
  }

  async deleteChannel(channelId: string): Promise<void> {
    const deleted = await this.store.deleteChannel(channelId);
    if (!deleted) {
      throw new NotFoundException(
        `Notification channel "${channelId}" was not found`,
      );
    }
  }

  async sendTest(channelId: string, actorId: string) {
    const channel = await this.store.getChannel(channelId);
    if (!channel) {
      throw new NotFoundException(
        `Notification channel "${channelId}" was not found`,
      );
    }
    return this.dispatcher.dispatchToChannel(
      channel,
      {
        eventType: 'notification.test',
        severity: 'MEDIUM',
        title: `Test notification for channel "${channel.name}"`,
        summary: `Triggered manually by ${actorId} to verify delivery wiring.`,
        occurredAt: new Date().toISOString(),
      },
      Date.now(),
      true,
    );
  }

  listDeliveries(limit = 50): Promise<readonly NotificationDeliveryRecord[]> {
    return this.store.listDeliveries(limit);
  }
}

function dedupeStrings(values?: readonly string[]): string[] {
  return [...new Set((values ?? []).map((v) => v.trim()).filter(Boolean))];
}

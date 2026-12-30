import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BusinessFactEnvelope, EventConsumerPort } from '@platform/events';
import { MetricsService } from '@platform/observability/metrics';
import {
  REALTIME_EVENT_PUBLISHER_PORT,
  type PlatformRealtimePublisherPort,
} from '@platform/realtime';
import { randomUUID } from 'node:crypto';
import {
  NOTIFICATION_DISPATCH_REQUESTED_EVENT_TYPE,
  NOTIFICATION_DISPATCH_REQUESTED_EVENT_VERSION,
  type NotificationDispatchPayload,
} from '../contracts';
import {
  channelMatchesDispatch,
  computeCooldownDedupKey,
  type NotificationChannel,
  type NotificationChannelType,
} from '../domain/notification-channel';
import {
  NOTIFICATION_ADAPTERS,
  NotificationDeliveryError,
  type NotificationChannelAdapter,
  type NotificationMessage,
} from './ports/notification-channel-adapter.port';
import {
  NOTIFICATION_STORE,
  type NotificationStorePort,
} from './ports/notification-store.port';

const DELIVERY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

@Injectable()
export class NotificationDispatchConsumer implements EventConsumerPort {
  private readonly logger = new Logger(NotificationDispatchConsumer.name);
  private readonly adapterMap: ReadonlyMap<
    NotificationChannelType,
    NotificationChannelAdapter
  >;

  readonly consumerId = 'notifications-dispatcher';
  readonly subscriptions = [
    {
      eventType: NOTIFICATION_DISPATCH_REQUESTED_EVENT_TYPE,
      eventVersion: NOTIFICATION_DISPATCH_REQUESTED_EVENT_VERSION,
    },
  ] as const;

  constructor(
    @Inject(NOTIFICATION_STORE)
    private readonly store: NotificationStorePort,
    @Inject(NOTIFICATION_ADAPTERS)
    adapters: readonly NotificationChannelAdapter[],
    @Optional() private readonly config?: ConfigService,
    @Optional()
    @Inject(REALTIME_EVENT_PUBLISHER_PORT)
    private readonly realtime?: PlatformRealtimePublisherPort,
    @Optional() private readonly metrics?: MetricsService,
  ) {
    this.adapterMap = new Map(adapters.map((a) => [a.type, a]));
  }

  async handle(fact: BusinessFactEnvelope): Promise<void> {
    if (
      fact.event_type !== NOTIFICATION_DISPATCH_REQUESTED_EVENT_TYPE ||
      fact.event_version !== NOTIFICATION_DISPATCH_REQUESTED_EVENT_VERSION
    ) {
      throw new TypeError(
        `NotificationDispatchConsumer only accepts ${NOTIFICATION_DISPATCH_REQUESTED_EVENT_TYPE} v1`,
      );
    }
    const payload = fact.payload as NotificationDispatchPayload;
    const channels = await this.store.listEnabledChannels();
    const matched = channels.filter((channel) =>
      channelMatchesDispatch(channel, {
        eventType: payload.event_type,
        severity: payload.severity,
        siteId: payload.site_id,
      }),
    );

    const nowMs = Date.now();
    const frontendBase = this.config
      ?.get<string>('FRONTEND_BASE_URL')
      ?.trim()
      .replace(/\/+$/, '');
    const message: NotificationMessage = {
      eventType: payload.event_type,
      severity: payload.severity,
      title: payload.title,
      summary: payload.summary,
      incidentId: payload.incident_id ?? null,
      assetRef: payload.asset_ref ?? null,
      siteId: payload.site_id ?? null,
      occurredAt: payload.occurred_at,
      deepLinkUrl:
        frontendBase && payload.incident_id
          ? `${frontendBase}/incidents/${encodeURIComponent(payload.incident_id)}`
          : null,
    };

    for (const channel of matched) {
      await this.dispatchToChannel(channel, message, nowMs, false);
    }
  }

  async dispatchToChannel(
    channel: NotificationChannel,
    message: NotificationMessage,
    nowMs = Date.now(),
    bypassCooldown = false,
  ): Promise<{
    readonly deliveryId: string;
    readonly status:
      'SENT' | 'FAILED' | 'SKIPPED_COOLDOWN' | 'SKIPPED_UNCONFIGURED';
    readonly errorCode: string | null;
  }> {
    const adapter = this.adapterMap.get(channel.type);
    const deliveryId = `ntf-${randomUUID()}`;
    const sentAt = new Date(nowMs);
    const expiresAt = new Date(nowMs + DELIVERY_TTL_MS);
    const dedupKey = bypassCooldown
      ? null
      : computeCooldownDedupKey({
          channelId: channel.channelId,
          eventType: message.eventType,
          incidentId: message.incidentId,
          nowMs,
          cooldownSeconds: channel.cooldownSeconds,
        });

    if (!adapter || !adapter.isConfigured()) {
      const status = 'SKIPPED_UNCONFIGURED';
      const errorCode = `${channel.type.toUpperCase()}_NOT_CONFIGURED`;
      await this.store.tryRecordDelivery({
        deliveryId,
        dedupKey: null,
        channelId: channel.channelId,
        channelType: channel.type,
        eventType: message.eventType,
        incidentId: message.incidentId ?? null,
        severity: message.severity,
        status,
        errorCode,
        providerMessageId: null,
        sentAt,
        expiresAt,
      });
      this.metrics?.recordNotificationDelivery(channel.type, status);
      await this.emitRealtime(deliveryId, channel, message, status, sentAt);
      return { deliveryId, status, errorCode };
    }

    const { reserved } = await this.store.tryRecordDelivery({
      deliveryId,
      dedupKey,
      channelId: channel.channelId,
      channelType: channel.type,
      eventType: message.eventType,
      incidentId: message.incidentId ?? null,
      severity: message.severity,
      status: 'SKIPPED_COOLDOWN',
      errorCode: null,
      providerMessageId: null,
      sentAt,
      expiresAt,
    });
    if (!reserved) {
      this.metrics?.recordNotificationDelivery(
        channel.type,
        'SKIPPED_COOLDOWN',
      );
      return { deliveryId, status: 'SKIPPED_COOLDOWN', errorCode: null };
    }

    try {
      const receipt = await adapter.send(channel, message);
      await this.store.finalizeDelivery(deliveryId, {
        status: 'SENT',
        errorCode: null,
        providerMessageId: receipt.providerMessageId ?? null,
      });
      this.metrics?.recordNotificationDelivery(channel.type, 'SENT');
      await this.emitRealtime(deliveryId, channel, message, 'SENT', sentAt);
      return { deliveryId, status: 'SENT', errorCode: null };
    } catch (error) {
      const code =
        error instanceof NotificationDeliveryError
          ? error.code
          : 'DELIVERY_FAILED';
      this.logger.warn(
        `Notification delivery failed for channel ${channel.channelId} (${channel.type}): ${code}`,
      );
      await this.store.finalizeDelivery(deliveryId, {
        status: 'FAILED',
        errorCode: code,
        providerMessageId: null,
      });
      this.metrics?.recordNotificationDelivery(channel.type, 'FAILED');
      await this.emitRealtime(deliveryId, channel, message, 'FAILED', sentAt);
      if (
        !bypassCooldown &&
        error instanceof NotificationDeliveryError &&
        error.retryable
      ) {
        throw error;
      }
      return { deliveryId, status: 'FAILED', errorCode: code };
    }
  }

  private async emitRealtime(
    deliveryId: string,
    channel: NotificationChannel,
    message: NotificationMessage,
    status: string,
    sentAt: Date,
  ): Promise<void> {
    if (!this.realtime) return;
    await this.realtime
      .publish({
        event_id: deliveryId,
        topic: 'notifications',
        type: 'notification.delivery_recorded',
        occurred_at: sentAt.toISOString(),
        entity_id: channel.channelId,
        payload: {
          delivery_id: deliveryId,
          channel_id: channel.channelId,
          channel_type: channel.type,
          event_type: message.eventType,
          incident_id: message.incidentId ?? null,
          severity: message.severity,
          status,
        },
      })
      .catch(() => undefined);
  }
}

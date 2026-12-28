import type {
  NotificationChannel,
  NotificationChannelType,
  NotificationSeverity,
} from '../../domain/notification-channel';

export interface NotificationMessage {
  readonly eventType: string;
  readonly severity: NotificationSeverity;
  readonly title: string;
  readonly summary: string;
  readonly incidentId?: string | null;
  readonly assetRef?: string | null;
  readonly siteId?: string | null;
  readonly occurredAt: string;
  readonly deepLinkUrl?: string | null;
}

export interface NotificationDeliveryReceipt {
  readonly status: 'SENT';
  readonly providerMessageId?: string;
}

export class NotificationDeliveryError extends Error {
  constructor(
    readonly code: string,
    readonly retryable: boolean,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'NotificationDeliveryError';
  }
}

export interface NotificationChannelAdapter {
  readonly type: NotificationChannelType;
  isConfigured(): boolean;
  send(
    channel: NotificationChannel,
    message: NotificationMessage,
  ): Promise<NotificationDeliveryReceipt>;
}

export const NOTIFICATION_ADAPTERS = Symbol('NOTIFICATION_ADAPTERS');

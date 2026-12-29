import { createHash } from 'node:crypto';
import type { RoleCode } from '@modules/iam';

export const NOTIFICATION_CHANNEL_TYPES = ['email', 'telegram'] as const;
export type NotificationChannelType =
  (typeof NOTIFICATION_CHANNEL_TYPES)[number];

export const NOTIFICATION_SEVERITIES = [
  'CRITICAL',
  'HIGH',
  'MEDIUM',
  'LOW',
] as const;
export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

export const NOTIFICATION_DELIVERY_STATUSES = [
  'SENT',
  'FAILED',
  'SKIPPED_COOLDOWN',
  'SKIPPED_UNCONFIGURED',
] as const;
export type NotificationDeliveryStatus =
  (typeof NOTIFICATION_DELIVERY_STATUSES)[number];

export interface NotificationRecipients {
  readonly emails: readonly string[];
  readonly telegramChatIds: readonly string[];
  readonly roleTargets: readonly RoleCode[];
}

export interface NotificationRouting {
  readonly eventTypes: readonly string[];
  readonly minSeverity: NotificationSeverity;
  readonly siteIds: readonly string[];
}

export interface NotificationChannel {
  readonly channelId: string;
  readonly name: string;
  readonly type: NotificationChannelType;
  readonly enabled: boolean;
  readonly recipients: NotificationRecipients;
  readonly routing: NotificationRouting;
  readonly cooldownSeconds: number;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NotificationDeliveryRecord {
  readonly deliveryId: string;
  readonly dedupKey: string | null;
  readonly channelId: string;
  readonly channelType: NotificationChannelType;
  readonly eventType: string;
  readonly incidentId: string | null;
  readonly severity: NotificationSeverity;
  readonly status: NotificationDeliveryStatus;
  readonly errorCode: string | null;
  readonly providerMessageId: string | null;
  readonly sentAt: Date;
  readonly expiresAt: Date;
}

const SEVERITY_RANK: Readonly<Record<NotificationSeverity, number>> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

export function meetsMinSeverity(
  actual: NotificationSeverity,
  minSeverity: NotificationSeverity,
): boolean {
  return SEVERITY_RANK[actual] >= SEVERITY_RANK[minSeverity];
}

export function channelMatchesDispatch(
  channel: NotificationChannel,
  event: {
    readonly eventType: string;
    readonly severity: NotificationSeverity;
    readonly siteId?: string | null;
  },
): boolean {
  if (!channel.enabled) return false;
  if (!meetsMinSeverity(event.severity, channel.routing.minSeverity)) {
    return false;
  }
  if (
    channel.routing.eventTypes.length > 0 &&
    !channel.routing.eventTypes.includes(event.eventType) &&
    !channel.routing.eventTypes.includes('*')
  ) {
    return false;
  }
  if (channel.routing.siteIds.length > 0) {
    if (!event.siteId || !channel.routing.siteIds.includes(event.siteId)) {
      return false;
    }
  }
  return true;
}

export function computeCooldownDedupKey(input: {
  readonly channelId: string;
  readonly eventType: string;
  readonly incidentId?: string | null;
  readonly nowMs: number;
  readonly cooldownSeconds: number;
}): string {
  const bucketSeconds = Math.max(60, input.cooldownSeconds);
  const bucket = Math.floor(input.nowMs / (bucketSeconds * 1000));
  const raw = [
    input.channelId,
    input.eventType,
    input.incidentId ?? 'global',
    String(bucket),
  ].join('|');
  return createHash('sha256').update(raw).digest('hex');
}

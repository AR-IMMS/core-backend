import { businessFactVersion } from '@platform/events';

export const NOTIFICATION_DISPATCH_REQUESTED_EVENT_TYPE =
  'notification.dispatch.requested';
export const NOTIFICATION_DISPATCH_REQUESTED_EVENT_VERSION =
  businessFactVersion(1);

export type NotificationDispatchSeverity =
  'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export interface NotificationDispatchPayload {
  readonly event_type: string;
  readonly severity: NotificationDispatchSeverity;
  readonly title: string;
  readonly summary: string;
  readonly incident_id?: string | null;
  readonly asset_ref?: string | null;
  readonly site_id?: string | null;
  readonly occurred_at: string;
}

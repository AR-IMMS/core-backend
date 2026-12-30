import type { MaintenanceWindowScopeType } from '../contracts/maintenance-window-queries.port';

export const MAINTENANCE_WINDOW_SCOPES = [
  'SITE',
  'ROOM',
  'RACK',
  'ASSET',
] as const;

export const MAINTENANCE_WINDOW_STATUSES = [
  'SCHEDULED',
  'ACTIVE',
  'COMPLETED',
  'CANCELLED',
] as const;

export type MaintenanceWindowStatus =
  (typeof MAINTENANCE_WINDOW_STATUSES)[number];

export interface MaintenanceWindowRecord {
  readonly windowId: string;
  readonly title: string;
  readonly reason: string | null;
  readonly scopeType: MaintenanceWindowScopeType;
  readonly scopeId: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly cancelledAt: Date | null;
  readonly cancelledBy: string | null;
  readonly cancelReason: string | null;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const MAX_WINDOW_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

export function deriveMaintenanceWindowStatus(
  window: Pick<MaintenanceWindowRecord, 'startsAt' | 'endsAt' | 'cancelledAt'>,
  now: Date = new Date(),
): MaintenanceWindowStatus {
  if (window.cancelledAt !== null) {
    return 'CANCELLED';
  }
  const nowMs = now.getTime();
  if (nowMs < window.startsAt.getTime()) {
    return 'SCHEDULED';
  }
  if (nowMs <= window.endsAt.getTime()) {
    return 'ACTIVE';
  }
  return 'COMPLETED';
}

export function validateMaintenanceWindowRange(
  startsAt: Date,
  endsAt: Date,
): string | null {
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) {
    return 'Invalid maintenance window timestamp.';
  }
  if (endsAt.getTime() <= startsAt.getTime()) {
    return 'ends_at must be strictly after starts_at.';
  }
  if (endsAt.getTime() - startsAt.getTime() > MAX_WINDOW_DURATION_MS) {
    return 'Maintenance window duration cannot exceed 30 days.';
  }
  return null;
}

export const SCOPE_PRECEDENCE: Readonly<
  Record<MaintenanceWindowScopeType, number>
> = {
  ASSET: 4,
  RACK: 3,
  ROOM: 2,
  SITE: 1,
};

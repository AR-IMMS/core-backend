import type { UnitOfWorkContext } from '@platform/events';
import type { MaintenanceStatus } from '../contracts/v1/maintenance-activity.v1';
import type { MaintenanceActivityRecord } from '../domain/maintenance-activity';

/** Filter criteria for listing Maintenance Activities. */
export interface ListMaintenanceFilter {
  readonly afterActivityId?: string;
  readonly pageSize: number;
  readonly ticketId?: number;
  readonly incidentId?: string;
  readonly status?: MaintenanceStatus;
  readonly assetId?: string;
  readonly scheduleId?: string;
  readonly maintenanceWindowId?: string;
  readonly updatedFrom?: Date;
  readonly updatedTo?: Date;
}

/** Cursor-paginated list of Maintenance Activities. */
export interface ListMaintenancePage {
  readonly activities: readonly MaintenanceActivityRecord[];
  readonly nextCursorActivityId: string | null;
}

/** Stored idempotency entry for safely retrying Maintenance mutations. */
export interface MaintenanceIdempotencyRecord {
  readonly key: string;
  readonly operation: string;
  readonly payloadHash: string;
  readonly responsePayload: Readonly<Record<string, unknown>>;
}

/** Persistence port owned by MaintenanceModule. */
export interface MaintenanceStorePort {
  findById(
    activityId: string,
    context?: UnitOfWorkContext,
  ): Promise<MaintenanceActivityRecord | null>;
  save(
    activity: MaintenanceActivityRecord,
    context: UnitOfWorkContext,
  ): Promise<MaintenanceActivityRecord>;
  list(filter: ListMaintenanceFilter): Promise<ListMaintenancePage>;
  /**
   * Counts other `IN_PROGRESS` activities that hold an asset lock (`requiresAssetLock=true`)
   * on the given `assetId`, excluding `excludeActivityId`.
   */
  countOtherInProgressLockingActivities(
    assetId: string,
    excludeActivityId: string,
    context?: UnitOfWorkContext,
  ): Promise<number>;
  findIdempotency(
    key: string,
    context?: UnitOfWorkContext,
  ): Promise<MaintenanceIdempotencyRecord | null>;
  saveIdempotency(
    record: MaintenanceIdempotencyRecord,
    context: UnitOfWorkContext,
  ): Promise<void>;
}

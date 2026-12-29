import type { UnitOfWorkContext } from '@platform/events';

export const MAINTENANCE_ASSET_LOCK_QUERIES_PORT = Symbol(
  'MAINTENANCE_ASSET_LOCK_QUERIES_PORT',
);

export interface MaintenanceAssetLockQueriesPort {
  hasActiveLockingActivity(
    assetId: string,
    context?: UnitOfWorkContext,
  ): Promise<boolean>;
}

export const MAINTENANCE_WINDOW_QUERIES_PORT = Symbol(
  'MAINTENANCE_WINDOW_QUERIES_PORT',
);

export type MaintenanceWindowScopeType = 'SITE' | 'ROOM' | 'RACK' | 'ASSET';

export interface MaintenanceWindowMatch {
  readonly windowId: string;
  readonly title: string;
  readonly scopeType: MaintenanceWindowScopeType;
  readonly scopeId: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
}

export interface MaintenanceWindowQueriesPort {
  findActiveWindowForTarget(input: {
    readonly assetId?: string | null;
    readonly rackId?: string | null;
    readonly roomId?: string | null;
    readonly siteId?: string | null;
    readonly at: Date;
  }): Promise<MaintenanceWindowMatch | null>;
}

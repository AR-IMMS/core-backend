import type { AssetRef } from '@modules/asset-topology';
import type { UnitOfWorkContext } from '@platform/events';

/**
 * Public query port exposed by SchedulingModule to evaluate whether an Asset
 * is currently suppressed by an ACTIVE Maintenance Window.
 */
export const SCHEDULING_WINDOW_QUERIES_PORT = Symbol(
  'SCHEDULING_WINDOW_QUERIES_PORT',
);

export interface SchedulingEvaluateSuppressionInputV1 {
  readonly assetRef: AssetRef;
  readonly siteId: string | null;
  readonly roomId: string | null;
  readonly rackId: string | null;
  readonly evaluatedAtUtc: Date;
}

export type SchedulingEvaluateSuppressionResultV1 =
  | { readonly decision: 'SUPPRESSED'; readonly windowId: string }
  | { readonly decision: 'ALLOW'; readonly windowId: null };

export interface SchedulingWindowQueriesPort {
  evaluateSuppression(
    input: SchedulingEvaluateSuppressionInputV1,
  ): Promise<SchedulingEvaluateSuppressionResultV1>;
  recordSuppressedAlerts?(
    windowId: string,
    count: number,
    context?: UnitOfWorkContext,
  ): Promise<void>;
}

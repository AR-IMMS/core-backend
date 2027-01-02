import type { AssetRef } from '@modules/asset-topology';
import type { UnitOfWorkContext } from '@platform/events';

/**
 * Inbound port evaluated by MonitoringModule when ingesting alerts to check
 * whether an Asset is currently covered by an ACTIVE Maintenance Window.
 *
 * Wired in the application composition root (`src/app/`) to keep the module
 * dependency graph strictly acyclic.
 */
export const ALERT_SUPPRESSION_WINDOW_EVALUATOR_PORT = Symbol(
  'ALERT_SUPPRESSION_WINDOW_EVALUATOR_PORT',
);

export interface EvaluateSuppressionInput {
  readonly assetRef: AssetRef;
  readonly siteId: string | null;
  readonly roomId: string | null;
  readonly rackId: string | null;
  readonly evaluatedAtUtc: Date;
}

export type EvaluateSuppressionResult =
  | { readonly decision: 'SUPPRESSED'; readonly windowId: string }
  | { readonly decision: 'ALLOW'; readonly windowId: null };

export interface AlertSuppressionWindowEvaluatorPort {
  evaluateSuppression(
    input: EvaluateSuppressionInput,
  ): Promise<EvaluateSuppressionResult>;
  recordSuppressedAlerts?(
    windowId: string,
    count: number,
    context?: UnitOfWorkContext,
  ): Promise<void>;
}

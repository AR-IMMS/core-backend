/**
 * Outbound port exposed by MonitoringModule to reconcile firing alerts that
 * were suppressed by a Maintenance Window once that window closes or cancels.
 */
export const MONITORING_WINDOW_RECONCILIATION_PORT = Symbol(
  'MONITORING_WINDOW_RECONCILIATION_PORT',
);

export interface ReconcileClosedWindowInput {
  readonly windowId: string;
  readonly reconciledAtUtc: Date;
  readonly requestContext?: {
    readonly request_id?: string;
    readonly trace_id?: string;
  };
}

export interface WindowReconciliationResultV1 {
  readonly schema_version: '1.0';
  readonly window_id: string;
  readonly reconciled_at_utc: string;
  readonly evaluated_count: number;
  readonly correlated_count: number;
  readonly reanchored_window_count: number;
  readonly retained_asset_maintenance_count: number;
  readonly affected_incident_ids: readonly string[];
}

export interface MonitoringWindowReconciliationPort {
  reconcileClosedWindow(
    input: ReconcileClosedWindowInput,
  ): Promise<WindowReconciliationResultV1>;
}

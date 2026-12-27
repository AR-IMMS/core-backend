/**
 * Read-only Gold query contract exposed by MonitoringModule for downstream
 * consumers (e.g. Scheduling Proactive Scan) without leaking domain/store types.
 */
export const MONITORING_ALERT_QUERIES_PORT = Symbol(
  'MONITORING_ALERT_QUERIES_PORT',
);

export type MonitoringAlertStatusV1 = 'firing' | 'resolved';

export type MonitoringAlertSeverityV1 = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export type MonitoringAlertSuppressionStateV1 =
  'NONE' | 'ASSET_MAINTENANCE' | 'SCHEDULED_WINDOW';

export interface MonitoringAlertSummaryV1 {
  readonly schema_version: '1.0';
  readonly alert_id: string;
  readonly fingerprint: string;
  readonly rule_uid: string;
  readonly asset_ref: string | null;
  readonly site_id: string | null;
  readonly room_id: string | null;
  readonly rack_id: string | null;
  readonly severity: MonitoringAlertSeverityV1;
  readonly status: MonitoringAlertStatusV1;
  readonly suppression_state: MonitoringAlertSuppressionStateV1;
  readonly suppressed_by_window_id: string | null;
  readonly occurrence_count: number;
  readonly starts_at_utc: string;
  readonly last_seen_at_utc: string;
  readonly labels: Readonly<Record<string, string>>;
}

export interface ListMonitoringAlertsQueryV1 {
  readonly cursor_alert_id?: string;
  readonly page_size: number;
  readonly status?: MonitoringAlertStatusV1;
  readonly suppression_state?: MonitoringAlertSuppressionStateV1;
  readonly site_id?: string;
  readonly room_id?: string;
  readonly rack_id?: string;
  readonly asset_ref?: string;
  readonly from_utc?: Date;
  readonly to_utc?: Date;
}

export interface MonitoringAlertPageV1 {
  readonly schema_version: '1.0';
  readonly alerts: readonly MonitoringAlertSummaryV1[];
  readonly next_cursor_alert_id: string | null;
}

export interface MonitoringAlertQueriesPort {
  listAlerts(
    query: ListMonitoringAlertsQueryV1,
  ): Promise<MonitoringAlertPageV1>;
}

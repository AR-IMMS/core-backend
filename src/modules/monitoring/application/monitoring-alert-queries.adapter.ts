import { Inject, Injectable } from '@nestjs/common';
import type {
  ListMonitoringAlertsQueryV1,
  MonitoringAlertPageV1,
  MonitoringAlertQueriesPort,
  MonitoringAlertSummaryV1,
} from '../contracts';
import type { NormalizedAlertRecord } from '../domain/normalized-alert';
import type { MonitoringAlertStorePort } from './monitoring-alert-store.port';
import { MONITORING_ALERT_STORE } from './monitoring-alert-store.token';

@Injectable()
export class MonitoringAlertQueriesAdapter implements MonitoringAlertQueriesPort {
  constructor(
    @Inject(MONITORING_ALERT_STORE)
    private readonly store: MonitoringAlertStorePort,
  ) {}

  async listAlerts(
    query: ListMonitoringAlertsQueryV1,
  ): Promise<MonitoringAlertPageV1> {
    const page = await this.store.listAlerts({
      afterAlertId: query.cursor_alert_id,
      pageSize: query.page_size,
      status: query.status,
      suppressionState: query.suppression_state,
      siteId: query.site_id,
      roomId: query.room_id,
      rackId: query.rack_id,
      assetRef: query.asset_ref,
      from: query.from_utc,
      to: query.to_utc,
    });

    return {
      schema_version: '1.0',
      alerts: page.alerts.map(toSummary),
      next_cursor_alert_id: page.nextCursorAlertId,
    };
  }
}

function toSummary(alert: NormalizedAlertRecord): MonitoringAlertSummaryV1 {
  return {
    schema_version: '1.0',
    alert_id: alert.alertId,
    fingerprint: alert.fingerprint,
    rule_uid: alert.ruleUid,
    asset_ref: alert.assetRef,
    site_id: alert.siteId,
    room_id: alert.roomId,
    rack_id: alert.rackId,
    severity: alert.severity,
    status: alert.status,
    suppression_state: alert.suppressionState,
    suppressed_by_window_id: alert.suppressedByWindowId,
    occurrence_count: alert.occurrenceCount,
    starts_at_utc: alert.startsAt.toISOString(),
    last_seen_at_utc: alert.lastSeenAt.toISOString(),
    labels: alert.labels,
  };
}

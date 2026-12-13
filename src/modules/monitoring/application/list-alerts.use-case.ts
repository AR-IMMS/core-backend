import { Inject, Injectable } from '@nestjs/common';
import type {
  ListAlertsFilter,
  ListAlertsPage,
  MonitoringAlertStorePort,
} from './monitoring-alert-store.port';
import { MONITORING_ALERT_STORE } from './monitoring-alert-store.token';

@Injectable()
export class ListAlertsUseCase {
  constructor(
    @Inject(MONITORING_ALERT_STORE)
    private readonly store: MonitoringAlertStorePort,
  ) {}

  execute(filter: ListAlertsFilter): Promise<ListAlertsPage> {
    return this.store.listAlerts(filter);
  }
}

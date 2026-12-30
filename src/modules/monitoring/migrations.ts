import { MONITORING_ALERTS_MIGRATION } from './infrastructure/mongodb/migrations/monitoring-alerts.migration';
import { MONITORING_ALERTS_QUERY_AND_SUPPRESSION_MIGRATION } from './infrastructure/mongodb/migrations/monitoring-alerts-query-and-suppression.migration';
import { MONITORING_ALERTS_WINDOW_RECONCILIATION_MIGRATION } from './infrastructure/mongodb/migrations/monitoring-alerts-window-reconciliation.migration';
import { MONITORING_WEBHOOK_IDEMPOTENCY_TTL_MIGRATION } from './infrastructure/mongodb/migrations/monitoring-webhook-idempotency-ttl.migration';

/** Monitoring-owned MongoDB migrations exposed to the application host. */
export const MONITORING_MONGO_MIGRATIONS = [
  MONITORING_ALERTS_MIGRATION,
  MONITORING_WEBHOOK_IDEMPOTENCY_TTL_MIGRATION,
  MONITORING_ALERTS_QUERY_AND_SUPPRESSION_MIGRATION,
  MONITORING_ALERTS_WINDOW_RECONCILIATION_MIGRATION,
] as const;

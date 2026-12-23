import { MONITORING_ALERTS_MIGRATION } from './infrastructure/mongodb/migrations/monitoring-alerts.migration';
import { MONITORING_WEBHOOK_IDEMPOTENCY_TTL_MIGRATION } from './infrastructure/mongodb/migrations/monitoring-webhook-idempotency-ttl.migration';

/** Monitoring-owned MongoDB migrations exposed to the application host. */
export const MONITORING_MONGO_MIGRATIONS = [
  MONITORING_ALERTS_MIGRATION,
  MONITORING_WEBHOOK_IDEMPOTENCY_TTL_MIGRATION,
] as const;

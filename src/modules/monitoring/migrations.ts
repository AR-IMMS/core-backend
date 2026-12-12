import { MONITORING_ALERTS_MIGRATION } from './infrastructure/mongodb/migrations/monitoring-alerts.migration';

/** Monitoring-owned MongoDB migrations exposed to the application host. */
export const MONITORING_MONGO_MIGRATIONS = [
  MONITORING_ALERTS_MIGRATION,
] as const;

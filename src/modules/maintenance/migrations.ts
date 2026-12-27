import { MAINTENANCE_ACTIVITIES_INDEXES_MIGRATION } from './infrastructure/mongodb/migrations/maintenance-activities-indexes.migration';
import { MAINTENANCE_ACTIVITIES_SCHEDULE_INDEXES_MIGRATION } from './infrastructure/mongodb/migrations/maintenance-activities-schedule-indexes.migration';
import { MAINTENANCE_IDEMPOTENCY_TTL_MIGRATION } from './infrastructure/mongodb/migrations/maintenance-idempotency-ttl.migration';

/** Maintenance-owned MongoDB migrations exposed to the application host. */
export const MAINTENANCE_MONGO_MIGRATIONS = [
  MAINTENANCE_ACTIVITIES_INDEXES_MIGRATION,
  MAINTENANCE_IDEMPOTENCY_TTL_MIGRATION,
  MAINTENANCE_ACTIVITIES_SCHEDULE_INDEXES_MIGRATION,
] as const;

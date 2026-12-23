import { MAINTENANCE_ACTIVITIES_INDEXES_MIGRATION } from './infrastructure/mongodb/migrations/maintenance-activities-indexes.migration';
import { MAINTENANCE_IDEMPOTENCY_TTL_MIGRATION } from './infrastructure/mongodb/migrations/maintenance-idempotency-ttl.migration';

/** Maintenance-owned MongoDB migrations exposed to the application host. */
export const MAINTENANCE_MONGO_MIGRATIONS = [
  MAINTENANCE_ACTIVITIES_INDEXES_MIGRATION,
  MAINTENANCE_IDEMPOTENCY_TTL_MIGRATION,
] as const;

import { INCIDENTS_FOUNDATION_MIGRATION } from './infrastructure/mongodb/migrations/incidents-foundation.migration';

/** Incidents-owned MongoDB migrations exposed to the application host. */
export const INCIDENTS_MONGO_MIGRATIONS = [
  INCIDENTS_FOUNDATION_MIGRATION,
] as const;

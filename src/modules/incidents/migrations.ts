import { INCIDENTS_FOUNDATION_MIGRATION } from './infrastructure/mongodb/migrations/incidents-foundation.migration';
import { INCIDENTS_QUERY_INDEXES_MIGRATION } from './infrastructure/mongodb/migrations/incidents-query-indexes.migration';

/** Incidents-owned MongoDB migrations exposed to the application host. */
export const INCIDENTS_MONGO_MIGRATIONS = [
  INCIDENTS_FOUNDATION_MIGRATION,
  INCIDENTS_QUERY_INDEXES_MIGRATION,
] as const;

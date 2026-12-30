import { SCHEDULING_INDEXES_MIGRATION } from './infrastructure/mongodb/migrations/scheduling-indexes.migration';
import { SCHEDULING_QUERY_INDEXES_MIGRATION } from './infrastructure/mongodb/migrations/scheduling-query-indexes.migration';

/** Scheduling-owned MongoDB migrations exposed to the application host. */
export const SCHEDULING_MONGO_MIGRATIONS = [
  SCHEDULING_INDEXES_MIGRATION,
  SCHEDULING_QUERY_INDEXES_MIGRATION,
] as const;

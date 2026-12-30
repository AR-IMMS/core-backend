import { IAM_INDEXES_MIGRATION } from './infrastructure/mongodb/migrations/iam-indexes.migration';
import { IAM_TECHNICIAN_INCIDENT_READ_BASELINE_MIGRATION } from './infrastructure/mongodb/migrations/technician-incident-read-baseline.migration';
import { IAM_USER_SETUP_TOKEN_INDEXES_MIGRATION } from './infrastructure/mongodb/migrations/user-setup-token-indexes.migration';

/** IAM-owned MongoDB migrations exposed for registration by the application host. */
export const IAM_MONGO_MIGRATIONS = [
  IAM_INDEXES_MIGRATION,
  IAM_USER_SETUP_TOKEN_INDEXES_MIGRATION,
  IAM_TECHNICIAN_INCIDENT_READ_BASELINE_MIGRATION,
] as const;

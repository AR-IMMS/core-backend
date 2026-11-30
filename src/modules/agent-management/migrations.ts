import { BOOTSTRAP_TOKEN_INDEXES_MIGRATION } from './infrastructure/mongodb/migrations/bootstrap-token-indexes.migration';
import { ENROLLMENT_INDEXES_MIGRATION } from './infrastructure/mongodb/migrations/enrollment-indexes.migration';
import { ENROLLMENT_RECOVERY_MIGRATION } from './infrastructure/mongodb/migrations/enrollment-recovery.migration';
import { AGENT_ACCESS_INDEXES_MIGRATION } from './infrastructure/mongodb/migrations/agent-access-indexes.migration';
import { AGENT_REGISTRY_QUERY_INDEXES_MIGRATION } from './infrastructure/mongodb/migrations/agent-registry-query-indexes.migration';
import { FLEET_ENROLLMENT_OPERATION_MIGRATION } from './infrastructure/mongodb/migrations/fleet-enrollment-operation.migration';
import { FLEET_BINDING_PROJECTION_MIGRATION } from './infrastructure/mongodb/migrations/fleet-binding-projection.migration';

import { FLEET_BINDING_GENERATION_MIGRATION } from './infrastructure/mongodb/migrations/fleet-binding-generation.migration';

export const AGENT_MANAGEMENT_MONGO_MIGRATIONS = [
  BOOTSTRAP_TOKEN_INDEXES_MIGRATION,
  ENROLLMENT_INDEXES_MIGRATION,
  ENROLLMENT_RECOVERY_MIGRATION,
  AGENT_ACCESS_INDEXES_MIGRATION,
  AGENT_REGISTRY_QUERY_INDEXES_MIGRATION,
  FLEET_ENROLLMENT_OPERATION_MIGRATION,
  FLEET_BINDING_PROJECTION_MIGRATION,
  FLEET_BINDING_GENERATION_MIGRATION,
] as const;

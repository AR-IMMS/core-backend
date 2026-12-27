import { IAM_MONGO_MIGRATIONS } from '@modules/iam/migrations';
import { AUDIT_MONGO_MIGRATIONS } from '@modules/audit/migrations';
import { ASSET_TOPOLOGY_MONGO_MIGRATIONS } from '@modules/asset-topology/migrations';
import { INCIDENTS_MONGO_MIGRATIONS } from '@modules/incidents/migrations';
import { MAINTENANCE_MONGO_MIGRATIONS } from '@modules/maintenance/migrations';
import { MONITORING_MONGO_MIGRATIONS } from '@modules/monitoring/migrations';
import { AGENT_MANAGEMENT_MONGO_MIGRATIONS } from '@modules/agent-management/migrations';
import { SCHEDULING_MONGO_MIGRATIONS } from '@modules/scheduling/migrations';
import type { MongoMigration } from '@platform/database/mongodb/migrations/mongo-migration';

// Export the migrations here. The order of the migrations in this array does not matter; they will be sorted by ID before being run.
// Import the migrations from their respective modules and add them to this array.
export const APPLICATION_MONGO_MIGRATIONS: readonly MongoMigration[] = [
  ...IAM_MONGO_MIGRATIONS,
  ...AUDIT_MONGO_MIGRATIONS,
  ...ASSET_TOPOLOGY_MONGO_MIGRATIONS,
  ...INCIDENTS_MONGO_MIGRATIONS,
  ...MAINTENANCE_MONGO_MIGRATIONS,
  ...MONITORING_MONGO_MIGRATIONS,
  ...AGENT_MANAGEMENT_MONGO_MIGRATIONS,
  ...SCHEDULING_MONGO_MIGRATIONS,
];

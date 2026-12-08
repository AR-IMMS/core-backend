import { AUDIT_FLEET_AGENT_INDEX_MIGRATION } from './infrastructure/mongodb/migrations/audit-fleet-agent-index.migration';

export const AUDIT_MONGO_MIGRATIONS = [
  AUDIT_FLEET_AGENT_INDEX_MIGRATION,
] as const;

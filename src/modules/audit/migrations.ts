import { AUDIT_FLEET_AGENT_INDEX_MIGRATION } from './infrastructure/mongodb/migrations/audit-fleet-agent-index.migration';
import { AUDIT_FLEET_EVENTS_INDEX_MIGRATION } from './infrastructure/mongodb/migrations/audit-fleet-events-index.migration';

export const AUDIT_MONGO_MIGRATIONS = [
  AUDIT_FLEET_AGENT_INDEX_MIGRATION,
  AUDIT_FLEET_EVENTS_INDEX_MIGRATION,
] as const;

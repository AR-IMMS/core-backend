import { FLEET_BINDING_PROJECTION_MIGRATION } from './infrastructure/mongodb/migrations/fleet-binding-projection.migration';
import { FLEET_BINDING_GENERATION_MIGRATION } from './infrastructure/mongodb/migrations/fleet-binding-generation.migration';

export const AGENT_MANAGEMENT_MONGO_MIGRATIONS = [
  FLEET_BINDING_PROJECTION_MIGRATION,
  FLEET_BINDING_GENERATION_MIGRATION,
] as const;

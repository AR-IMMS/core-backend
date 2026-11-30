import type { MongoMigration } from '@platform/database/mongodb/migrations';
import { fleetMongoCollection } from '../fleet-mongo.types';

/** Existing projections are reconciled through verified enrollment sync, not guessed in migration. */
export const FLEET_BINDING_GENERATION_MIGRATION: MongoMigration = {
  id: '20261130T000000Z_agent_fleet_binding_generation',
  module: 'agent-management',
  description: 'Enforce unique known Fleet binding generations',
  async up(connection) {
    await fleetMongoCollection(
      connection,
      'agent_management_fleet_bindings',
    ).createIndex(
      { fleetBindingId: 1 },
      {
        unique: true,
        name: 'uq_agent_fleet_binding_generation',
        partialFilterExpression: { fleetBindingId: { $type: 'string' } },
      },
    );
  },
};

import type { EnvConfig } from './env.schema';

export interface DatabaseConfig {
  mongodb: {
    uri: string | undefined;
    dbName: string;
  };
}

/**
 * Maps validated environment variables to the database configuration namespace.
 */
export function createDatabaseConfig(environment: EnvConfig): DatabaseConfig {
  return {
    mongodb: {
      uri: environment.MONGODB_URI,
      dbName: environment.MONGODB_DB_NAME,
    },
  };
}

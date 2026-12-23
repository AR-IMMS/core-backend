import { createDatabaseConfig } from '../database.config';
import { envSchema } from '../env.schema';

describe('createDatabaseConfig', () => {
  test('returns default MongoDB config without legacy postgresql namespace', () => {
    const env = envSchema.parse({});
    const dbConfig = createDatabaseConfig(env);

    expect(dbConfig).toEqual({
      mongodb: {
        uri: undefined,
        dbName: 'ar_imms_core',
      },
    });
    expect('postgresql' in dbConfig).toBe(false);
  });

  test('maps explicit MONGODB_URI and MONGODB_DB_NAME', () => {
    const env = envSchema.parse({
      MONGODB_URI: 'mongodb://localhost:27017/custom',
      MONGODB_DB_NAME: 'custom_db',
    });

    expect(createDatabaseConfig(env)).toEqual({
      mongodb: {
        uri: 'mongodb://localhost:27017/custom',
        dbName: 'custom_db',
      },
    });
  });
});

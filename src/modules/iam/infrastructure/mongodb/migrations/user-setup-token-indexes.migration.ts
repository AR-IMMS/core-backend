import type { MongoMigration } from '@platform/database/mongodb/migrations';

/** Creates token lookup and expiry indexes for email based account setup. */
export const IAM_USER_SETUP_TOKEN_INDEXES_MIGRATION: MongoMigration = {
  id: '20261205T000000Z_iam_user_setup_token_indexes',
  module: 'iam',
  description: 'Create IAM user setup token indexes',
  async up(connection) {
    const database = connection.db;
    if (!database)
      throw new Error('MongoDB connection has no active database.');
    const tokens = database.collection('iam_user_setup_tokens');
    await tokens.createIndex(
      { setupRequestId: 1 },
      { unique: true, name: 'uq_iam_user_setup_request_id' },
    );
    await tokens.createIndex(
      { tokenHash: 1 },
      { unique: true, name: 'uq_iam_user_setup_token_hash' },
    );
    await tokens.createIndex(
      { userId: 1, consumedAt: 1, revokedAt: 1 },
      { name: 'ix_iam_user_setup_token_pending' },
    );
    await tokens.createIndex(
      { userId: 1 },
      {
        unique: true,
        name: 'uq_iam_user_setup_token_active_user',
        partialFilterExpression: { consumedAt: null, revokedAt: null },
      },
    );
    await tokens.createIndex(
      { expiresAt: 1 },
      {
        expireAfterSeconds: 0,
        name: 'ttl_iam_user_setup_token_expiry',
      },
    );
  },
};

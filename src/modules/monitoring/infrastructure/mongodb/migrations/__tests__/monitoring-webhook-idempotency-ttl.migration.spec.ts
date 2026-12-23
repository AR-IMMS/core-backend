import type { Connection } from 'mongoose';
import { MONITORING_WEBHOOK_IDEMPOTENCY_TTL_MIGRATION } from '../monitoring-webhook-idempotency-ttl.migration';

describe('MONITORING_WEBHOOK_IDEMPOTENCY_TTL_MIGRATION', () => {
  it('creates a 24h TTL index on monitoring_webhook_idempotency.createdAt', async () => {
    const createIndex = jest
      .fn()
      .mockResolvedValue('ttl_monitoring_webhook_idempotency_created_at');
    const database = {
      collection: jest.fn(() => ({ createIndex })),
    };
    const connection = { db: database } as unknown as Connection;

    await MONITORING_WEBHOOK_IDEMPOTENCY_TTL_MIGRATION.up(connection);

    expect(database.collection).toHaveBeenCalledWith(
      'monitoring_webhook_idempotency',
    );
    expect(createIndex).toHaveBeenCalledWith(
      { createdAt: 1 },
      {
        expireAfterSeconds: 86_400,
        name: 'ttl_monitoring_webhook_idempotency_created_at',
      },
    );
  });
});

/* eslint-disable @typescript-eslint/unbound-method -- Jest matchers inspect mocked methods. */
import type { UnitOfWorkContext } from '@platform/events';
import type { MongoUserSetupTokenModel } from '../mongo-user-setup-token.store';
import { MongoUserSetupTokenStore } from '../mongo-user-setup-token.store';

describe('MongoUserSetupTokenStore', () => {
  test('revokes previous setup tokens and clears encrypted delivery material transactionally', async () => {
    const session = {};
    const context = session as UnitOfWorkContext;
    const query = { exec: jest.fn().mockResolvedValue({ modifiedCount: 1 }) };
    const model = {
      updateMany: jest.fn().mockReturnValue(query),
    } as unknown as MongoUserSetupTokenModel;
    const store = new MongoUserSetupTokenStore(model);
    const revokedAt = new Date(20);

    await store.revokePendingForUser('user-1', revokedAt, context);

    expect(model.updateMany).toHaveBeenCalledWith(
      { userId: 'user-1', consumedAt: null, revokedAt: null },
      { $set: { revokedAt, encryptedToken: null } },
      { session },
    );
  });

  test('consumes a live token atomically within the unit of work', async () => {
    const session = {};
    const context = session as UnitOfWorkContext;
    const query = {
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue({ userId: 'user-1' }),
    };
    const model = {
      findOneAndUpdate: jest.fn().mockReturnValue(query),
    } as unknown as MongoUserSetupTokenModel;
    const store = new MongoUserSetupTokenStore(model);

    await expect(
      store.consume('sha256-hash', new Date(10), context),
    ).resolves.toBe('user-1');

    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      {
        tokenHash: 'sha256-hash',
        expiresAt: { $gt: new Date(10) },
        consumedAt: null,
        revokedAt: null,
      },
      { $set: { consumedAt: new Date(10), encryptedToken: null } },
      { returnDocument: 'after', session },
    );
  });

  test('returns the encrypted delivery copy only while the request is live and undelivered', async () => {
    const delivery = {
      setupRequestId: 'request-1',
      userId: 'user-1',
      email: 'operator@example.test',
      username: 'operator',
      expiresAt: new Date(100),
      encryptedToken: { ciphertext: 'sealed', iv: 'iv', authTag: 'tag' },
    };
    const query = {
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(delivery),
    };
    const model = {
      findOne: jest.fn().mockReturnValue(query),
    } as unknown as MongoUserSetupTokenModel;
    const store = new MongoUserSetupTokenStore(model);

    await expect(
      store.findPendingDelivery('request-1', new Date(50)),
    ).resolves.toEqual(delivery);

    expect(model.findOne).toHaveBeenCalledWith({
      setupRequestId: 'request-1',
      expiresAt: { $gt: new Date(50) },
      consumedAt: null,
      revokedAt: null,
      deliveredAt: null,
    });
    expect(query.select).toHaveBeenCalledWith('+encryptedToken');
  });

  test('clears encrypted delivery material after provider success', async () => {
    const query = { exec: jest.fn().mockResolvedValue({ matchedCount: 1 }) };
    const model = {
      updateOne: jest.fn().mockReturnValue(query),
    } as unknown as MongoUserSetupTokenModel;
    const store = new MongoUserSetupTokenStore(model);
    const deliveredAt = new Date(100);

    await store.markDelivered('request-1', deliveredAt);

    expect(model.updateOne).toHaveBeenCalledWith(
      { setupRequestId: 'request-1', deliveredAt: null },
      { $set: { deliveredAt, encryptedToken: null } },
    );
  });

  test('permanently removes all setup tokens for a user within the transaction', async () => {
    const session = {};
    const context = session as UnitOfWorkContext;
    const query = { exec: jest.fn().mockResolvedValue({ deletedCount: 3 }) };
    const model = {
      deleteMany: jest.fn().mockReturnValue(query),
    } as unknown as MongoUserSetupTokenModel;
    const store = new MongoUserSetupTokenStore(model);

    await expect(store.deleteForUser('user-1', context)).resolves.toBe(3);

    expect(model.deleteMany).toHaveBeenCalledWith(
      { userId: 'user-1' },
      { session },
    );
  });
});

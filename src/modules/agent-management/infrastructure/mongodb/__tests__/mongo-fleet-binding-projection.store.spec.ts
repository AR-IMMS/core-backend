import type { Connection } from 'mongoose';
import type { UnitOfWorkContext } from '@platform/events';
import { MongoFleetBindingProjectionStore } from '../mongo-fleet-binding-projection.store';

const target = {
  bindingId: 'fleet:invitation-1',
  invitationId: 'invitation-1',
  installationId: 'agent-1',
  nodeId: 'node-1',
  fleetBindingId: 'generation-1',
};
const createdAt = new Date('2026-11-30T00:00:00Z');
const active = { ...target, status: 'active', createdAt };
const context = {} as UnitOfWorkContext;

function fixture() {
  const collection = {
    findOne: jest.fn(),
    insertOne: jest.fn(),
    updateOne: jest.fn(),
  };
  const connection = {
    db: { collection: () => collection },
  } as unknown as Connection;
  return {
    collection,
    store: new MongoFleetBindingProjectionStore(connection),
  };
}

describe('MongoFleetBindingProjectionStore generation fences', () => {
  test('stores the verified generation on first creation', async () => {
    const { collection, store } = fixture();
    collection.findOne.mockResolvedValue(null);
    await expect(store.upsert({ ...target, createdAt }, context)).resolves.toBe(
      'CREATED',
    );
    expect(collection.insertOne).toHaveBeenCalledWith(
      { ...active, source: 'fleet' },
      { session: context },
    );
  });

  test.each([
    { ...active, fleetBindingId: 'other-generation' },
    { ...active, bindingId: 'fleet:other' },
    { ...active, nodeId: 'other-node' },
    { ...active, revokedAt: createdAt },
  ])(
    'rejects mismatched or inconsistent existing records',
    async (document) => {
      const { collection, store } = fixture();
      collection.findOne.mockResolvedValue(document);
      await expect(
        store.upsert({ ...target, createdAt }, context),
      ).resolves.toBe('CONFLICT');
      expect(collection.updateOne).not.toHaveBeenCalled();
      expect(collection.insertOne).not.toHaveBeenCalled();
    },
  );

  test('returns a read-only replay of the same active generation', async () => {
    const { collection, store } = fixture();
    collection.findOne.mockResolvedValue(active);
    await expect(store.upsert({ ...target, createdAt }, context)).resolves.toBe(
      'EXISTS',
    );
    expect(collection.updateOne).not.toHaveBeenCalled();
  });

  test('backfills only an exact active legacy projection', async () => {
    const { collection, store } = fixture();
    collection.findOne.mockResolvedValue({
      ...active,
      fleetBindingId: undefined,
    });
    collection.updateOne.mockResolvedValue({ matchedCount: 1 });
    await expect(store.upsert({ ...target, createdAt }, context)).resolves.toBe(
      'EXISTS',
    );
    expect(collection.updateOne).toHaveBeenCalledWith(
      {
        bindingId: target.bindingId,
        status: 'active',
        fleetBindingId: { $exists: false },
      },
      { $set: { fleetBindingId: target.fleetBindingId } },
      { session: context },
    );
  });

  test('never queries an aborted transaction after duplicate-key insert failure', async () => {
    const { collection, store } = fixture();
    collection.findOne.mockResolvedValue(null);
    collection.insertOne.mockRejectedValue(
      Object.assign(new Error('duplicate'), { code: 11000 }),
    );
    await expect(
      store.upsert({ ...target, createdAt }, context),
    ).rejects.toMatchObject({ code: 11000 });
    expect(collection.findOne).toHaveBeenCalledTimes(2);
  });

  test('conditional revocation uses all immutable identities', async () => {
    const { collection, store } = fixture();
    collection.findOne.mockResolvedValue(active);
    collection.updateOne.mockResolvedValue({ matchedCount: 1 });
    await expect(
      store.revoke(
        { target, operationId: 'unlink-1', revokedAt: createdAt },
        context,
      ),
    ).resolves.toBe('REVOKED');
    expect(collection.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ ...target, status: 'active' }),
      {
        $set: {
          status: 'revoked',
          revocationOperationId: 'unlink-1',
          revokedAt: createdAt,
        },
      },
      { session: context },
    );
  });

  test('same revocation replays but a different operation cannot claim it', async () => {
    const { collection, store } = fixture();
    collection.findOne.mockResolvedValue({
      ...active,
      status: 'revoked',
      revokedAt: createdAt,
      revocationOperationId: 'unlink-1',
    });
    await expect(
      store.revoke(
        { target, operationId: 'unlink-1', revokedAt: createdAt },
        context,
      ),
    ).resolves.toBe('ALREADY_REVOKED');
    await expect(
      store.revoke(
        { target, operationId: 'other', revokedAt: createdAt },
        context,
      ),
    ).resolves.toBe('CONFLICT');
    await expect(store.upsert({ ...target, createdAt }, context)).resolves.toBe(
      'REVOKED',
    );
    expect(collection.updateOne).not.toHaveBeenCalled();
  });

  test('revokeActive transitions active binding idempotently without revocationOperationId', async () => {
    const { collection, store } = fixture();
    collection.findOne.mockResolvedValueOnce(null);
    await expect(
      store.revokeActive(
        { bindingId: target.bindingId, revokedAt: createdAt },
        context,
      ),
    ).resolves.toBe('NOT_FOUND');

    collection.findOne.mockResolvedValueOnce({
      ...active,
      status: 'revoked',
      revokedAt: createdAt,
    });
    await expect(
      store.revokeActive(
        { bindingId: target.bindingId, revokedAt: createdAt },
        context,
      ),
    ).resolves.toBe('ALREADY_REVOKED');

    collection.findOne.mockResolvedValueOnce(active);
    collection.updateOne.mockResolvedValueOnce({ matchedCount: 1 });
    await expect(
      store.revokeActive(
        { bindingId: target.bindingId, revokedAt: createdAt },
        context,
      ),
    ).resolves.toBe('REVOKED');
    expect(collection.updateOne).toHaveBeenCalledWith(
      {
        bindingId: target.bindingId,
        status: 'active',
        revokedAt: { $exists: false },
      },
      { $set: { status: 'revoked', revokedAt: createdAt } },
      { session: context },
    );
  });
});

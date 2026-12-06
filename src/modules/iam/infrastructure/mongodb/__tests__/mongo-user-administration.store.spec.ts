import type { UnitOfWorkContext } from '@platform/events';
import type { ClientSession } from 'mongoose';
import { MongoUserAdministrationStore } from '../mongo-user-administration.store';

describe('MongoUserAdministrationStore', () => {
  /** Directory filtering, presence derivation, then cursor ordering happen before limiting. */
  test('filters the user directory before pagination and projects no credentials', async () => {
    const now = new Date('2026-10-16T12:00:00.000Z');
    const documents = [
      {
        userId: 'user-2',
        username: 'Operator',
        email: 'op@example.test',
        normalizedUsername: 'operator',
        normalizedEmail: 'op@example.test',
        displayName: null,
        role: 'OPERATOR',
        status: 'ACTIVE',
        additionalPermissions: [],
        mustChangePassword: true,
        createdAt: new Date('2026-10-16T12:00:00.000Z'),
        updatedAt: new Date('2026-10-16T12:00:00.000Z'),
        auditSequence: 0,
        presenceStatus: 'ONLINE',
      },
    ];
    let capturedPipeline: readonly Record<string, unknown>[] | undefined;
    const userModel = {
      aggregate: jest.fn((pipeline: readonly Record<string, unknown>[]) => {
        capturedPipeline = pipeline;
        return { exec: jest.fn().mockResolvedValue(documents) };
      }),
    };
    const store = new MongoUserAdministrationStore(
      userModel as never,
      {} as never,
      () => now,
    );

    const result = await store.listUsers({
      afterUserId: 'user-1',
      limit: 4,
      search: 'alex.+',
      role: 'OPERATOR',
      status: 'ACTIVE',
      presenceStatus: 'ONLINE',
    });

    const pipeline = capturedPipeline ?? [];
    expect(pipeline[0]).toEqual({
      $match: {
        userId: { $gt: 'user-1' },
        role: 'OPERATOR',
        status: 'ACTIVE',
        $or: [
          { normalizedUsername: { $regex: '^alex\\.\\+' } },
          { normalizedEmail: { $regex: '^alex\\.\\+' } },
        ],
      },
    });
    expect(pipeline[1]).toMatchObject({
      $lookup: {
        from: 'iam_sessions',
        localField: 'userId',
        foreignField: 'userId',
        pipeline: [
          {
            $match: {
              revokedAt: null,
              expiresAt: { $gt: now },
              presenceLeaseExpiresAt: { $gt: now },
            },
          },
          { $limit: 1 },
          { $project: { _id: 0, userId: 1 } },
        ],
        as: 'livePresenceSessions',
      },
    });
    const presenceMatchIndex = pipeline.findIndex(
      (stage) =>
        JSON.stringify(stage) ===
        JSON.stringify({
          $match: { presenceStatus: 'ONLINE' },
        }),
    );
    const sortIndex = pipeline.findIndex(
      (stage) =>
        JSON.stringify(stage) === JSON.stringify({ $sort: { userId: 1 } }),
    );
    const limitIndex = pipeline.findIndex(
      (stage) => JSON.stringify(stage) === JSON.stringify({ $limit: 4 }),
    );
    expect(presenceMatchIndex).toBeGreaterThan(0);
    expect(presenceMatchIndex).toBeLessThan(sortIndex);
    expect(sortIndex).toBeLessThan(limitIndex);
    expect(pipeline.at(-1)).toEqual({
      $project: {
        _id: 0,
        userId: 1,
        username: 1,
        email: 1,
        displayName: 1,
        role: 1,
        status: 1,
        additionalPermissions: 1,
        mustChangePassword: 1,
        createdAt: 1,
        updatedAt: 1,
        auditSequence: 1,
        presenceStatus: 1,
      },
    });
    expect(result.items[0]).toMatchObject({
      userId: 'user-2',
      presenceStatus: 'ONLINE',
    });
    expect(result.hasMore).toBe(false);
    expect(JSON.stringify(pipeline)).not.toContain('passwordHash');
    expect(JSON.stringify(pipeline)).toContain(now.toISOString());
  });

  /** An unfiltered directory page derives presence only after it has been bounded. */
  test('limits unfiltered directory rows before looking up presence', async () => {
    let capturedPipeline: readonly Record<string, unknown>[] | undefined;
    const userModel = {
      aggregate: jest.fn((pipeline: readonly Record<string, unknown>[]) => {
        capturedPipeline = pipeline;
        return { exec: jest.fn().mockResolvedValue([]) };
      }),
    };
    const store = new MongoUserAdministrationStore(
      userModel as never,
      {} as never,
      () => new Date('2026-10-16T12:00:00.000Z'),
    );

    await store.listUsers({ limit: 11, search: 'alex' });

    const pipeline = capturedPipeline ?? [];
    const sortIndex = pipeline.findIndex(
      (stage) =>
        JSON.stringify(stage) === JSON.stringify({ $sort: { userId: 1 } }),
    );
    const limitIndex = pipeline.findIndex(
      (stage) => JSON.stringify(stage) === JSON.stringify({ $limit: 11 }),
    );
    const lookupIndex = pipeline.findIndex((stage) => '$lookup' in stage);

    expect(sortIndex).toBeGreaterThan(-1);
    expect(sortIndex).toBeLessThan(limitIndex);
    expect(limitIndex).toBeLessThan(lookupIndex);
  });

  /** A stale sequence cannot update a user or allocate an Audit resource sequence. */
  test('uses the expected sequence in conditional updates', async () => {
    const writeQuery = {
      exec: jest.fn().mockResolvedValue({ matchedCount: 0 }),
    };
    const userModel = {
      updateOne: jest.fn().mockReturnValue(writeQuery),
    };
    const context = {} as UnitOfWorkContext;
    const store = new MongoUserAdministrationStore(
      userModel as never,
      {} as never,
    );

    await expect(
      store.setStatus(
        {
          userId: 'user-2',
          expectedSequence: 7,
          status: 'INACTIVE',
          updatedAt: new Date('2026-10-16T12:00:00.000Z'),
        },
        context,
      ),
    ).resolves.toBeNull();
    expect(userModel.updateOne.mock.calls[0]).toMatchObject([
      { userId: 'user-2', auditSequence: 7 },
      { $set: { status: 'INACTIVE' }, $inc: { auditSequence: 1 } },
      { session: context, timestamps: false },
    ]);
  });

  /** It serializes last-admin changes by incrementing another active admin's guard. */
  test('guards active-admin removal inside the caller transaction', async () => {
    const guardQuery = {
      sort: jest.fn().mockReturnThis(),
      session: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue({ userId: 'admin-1' }),
    };
    const writeQuery = {
      exec: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    const userModel = {
      findOne: jest.fn().mockReturnValue(guardQuery),
      updateOne: jest.fn().mockReturnValue(writeQuery),
    };
    const context = {} as UnitOfWorkContext;
    const store = new MongoUserAdministrationStore(
      userModel as never,
      {} as never,
    );

    await expect(store.guardActiveAdminSet('admin-2', context)).resolves.toBe(
      true,
    );

    expect(userModel.findOne).toHaveBeenCalledWith({
      role: 'IT_ADMIN',
      status: 'ACTIVE',
      userId: { $ne: 'admin-2' },
    });
    expect(userModel.updateOne).toHaveBeenCalledWith(
      { userId: 'admin-1', role: 'IT_ADMIN', status: 'ACTIVE' },
      { $inc: { adminGuardVersion: 1 } },
      { session: context as unknown as ClientSession, timestamps: false },
    );
  });

  test('deletes a user conditionally and removes their sessions in the transaction', async () => {
    const context = {} as UnitOfWorkContext;
    const deleteUserQuery = {
      exec: jest.fn().mockResolvedValue({ deletedCount: 1 }),
    };
    const deleteSessionQuery = {
      exec: jest.fn().mockResolvedValue({ deletedCount: 2 }),
    };
    const userModel = { deleteOne: jest.fn().mockReturnValue(deleteUserQuery) };
    const sessionModel = {
      deleteMany: jest.fn().mockReturnValue(deleteSessionQuery),
    };
    const store = new MongoUserAdministrationStore(
      userModel as never,
      sessionModel as never,
    );

    await expect(
      store.deleteUser({ userId: 'user-2', expectedSequence: 7 }, context),
    ).resolves.toBe(8);
    await expect(store.deleteSessions('user-2', context)).resolves.toBe(2);
    expect(userModel.deleteOne).toHaveBeenCalledWith(
      { userId: 'user-2', auditSequence: 7 },
      { session: context as unknown as ClientSession },
    );
    expect(sessionModel.deleteMany).toHaveBeenCalledWith(
      { userId: 'user-2' },
      { session: context as unknown as ClientSession },
    );
  });
});

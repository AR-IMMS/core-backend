import type { Connection } from 'mongoose';
import type { UnitOfWorkContext } from '@platform/events';
import { MongoFleetEnrollmentOperationStore } from '../mongo-fleet-enrollment-operation.store';

describe('MongoFleetEnrollmentOperationStore', () => {
  const updateOne = jest.fn<
    Promise<{ matchedCount: number }>,
    [
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options: { session: UnitOfWorkContext },
    ]
  >();
  const findOne = jest.fn<
    Promise<Record<string, unknown> | null>,
    [filter: Record<string, unknown>, options: { session: UnitOfWorkContext }]
  >();
  const collection = { updateOne, findOne };
  const connection = {
    db: { collection: jest.fn(() => collection) },
  } as unknown as Connection;
  const store = new MongoFleetEnrollmentOperationStore(connection);
  const context = {} as UnitOfWorkContext;
  const input = {
    operationId: 'operation-1',
    invitationId: 'invitation-1',
    status: 'PENDING' as const,
    expiresAt: new Date('2026-11-23T00:00:00Z'),
    updatedAt: new Date('2026-11-22T00:00:00Z'),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('reports the first durable invitation mapping so audit is emitted once', async () => {
    updateOne.mockResolvedValueOnce({ matchedCount: 1 });

    await expect(store.recordInvitation(input, context)).resolves.toBe(true);
    expect(updateOne.mock.calls[0]?.[0]).toMatchObject({
      operationId: input.operationId,
      invitationId: { $exists: false },
    });
    expect(updateOne.mock.calls[0]?.[1].$set).toMatchObject({
      invitationId: input.invitationId,
    });
    expect(findOne).not.toHaveBeenCalled();
  });

  test('never reopens a terminal invitation when a stale Fleet retry arrives', async () => {
    updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    findOne.mockResolvedValueOnce({
      operationId: input.operationId,
      invitationId: input.invitationId,
      status: 'CANCELLED',
    });

    await expect(store.recordInvitation(input, context)).resolves.toBe(false);
    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  test('does not claim a second invitation audit when the mapping already exists', async () => {
    updateOne
      .mockResolvedValueOnce({ matchedCount: 0 })
      .mockResolvedValueOnce({ matchedCount: 1 });
    findOne.mockResolvedValueOnce({
      operationId: input.operationId,
      invitationId: input.invitationId,
      status: 'INVITATION_ISSUED',
    });

    await expect(store.recordInvitation(input, context)).resolves.toBe(false);
    expect(updateOne).toHaveBeenCalledTimes(2);
  });

  const target = {
    bindingId: 'fleet:invitation-1',
    invitationId: 'invitation-1',
    installationId: 'agent-1',
    nodeId: 'node-1',
    fleetBindingId: 'generation-1',
  };

  test('does not regress SYNC_PENDING when a stale pending invitation arrives', async () => {
    updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    findOne.mockResolvedValueOnce({
      ...input,
      status: 'SYNC_PENDING',
      installationId: target.installationId,
    });
    await expect(store.recordInvitation(input, context)).resolves.toBe(false);
    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  test('uses full generation and terminal state fences for markBound', async () => {
    findOne.mockResolvedValueOnce({ status: 'SYNC_PENDING' });
    updateOne.mockResolvedValueOnce({ matchedCount: 1 });
    await store.markBound(
      { operationId: input.operationId, target, updatedAt: input.updatedAt },
      context,
    );
    expect(updateOne.mock.calls[0]?.[0]).toMatchObject({
      operationId: input.operationId,
      invitationId: target.invitationId,
      installationId: target.installationId,
      nodeId: target.nodeId,
      status: { $in: ['SYNC_PENDING', 'BOUND'] },
      $or: [
        { fleetBindingId: target.fleetBindingId },
        { fleetBindingId: { $exists: false } },
      ],
    });
  });

  test('rejects a revoked enrollment on a stale markBound', async () => {
    findOne.mockResolvedValueOnce({ status: 'REVOKED' });
    updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    await expect(
      store.markBound(
        { operationId: input.operationId, target, updatedAt: input.updatedAt },
        context,
      ),
    ).rejects.toMatchObject({ code: 'FLEET_OPERATION_TERMINAL' });
  });

  test('canonical markBound does not rewrite a completed generation', async () => {
    findOne.mockResolvedValueOnce({
      status: 'BOUND',
      fleetBindingId: target.fleetBindingId,
    });
    await store.markBound(
      { operationId: input.operationId, target, updatedAt: input.updatedAt },
      context,
    );
    expect(updateOne).not.toHaveBeenCalled();
  });

  test('markRevoked is scoped to a bound enrollment with exact identities', async () => {
    findOne.mockResolvedValueOnce({ status: 'BOUND' });
    updateOne.mockResolvedValueOnce({ matchedCount: 1 });
    await store.markRevoked(
      {
        enrollmentOperationId: input.operationId,
        target,
        revocationOperationId: 'unlink-1',
        revokedAt: input.updatedAt,
      },
      context,
    );
    expect(updateOne.mock.calls[0]?.[0]).toMatchObject({
      operationId: input.operationId,
      invitationId: target.invitationId,
      installationId: target.installationId,
      nodeId: target.nodeId,
      fleetBindingId: target.fleetBindingId,
      status: 'BOUND',
    });
    expect(updateOne.mock.calls[0]?.[1].$set).toMatchObject({
      status: 'REVOKED',
      revocationOperationId: 'unlink-1',
      revokedAt: input.updatedAt,
    });
  });

  test('rejects a different revocation operation on replay', async () => {
    findOne.mockResolvedValueOnce({
      status: 'REVOKED',
      revocationOperationId: 'other',
      revokedAt: input.updatedAt,
    });
    await expect(
      store.markRevoked(
        {
          enrollmentOperationId: input.operationId,
          target,
          revocationOperationId: 'unlink-1',
          revokedAt: input.updatedAt,
        },
        context,
      ),
    ).rejects.toMatchObject({ code: 'FLEET_OPERATION_TERMINAL' });
    expect(updateOne).not.toHaveBeenCalled();
  });

  test('persists and hydrates optional targetAgentId in begin and findByIdempotencyHash', async () => {
    const insertOne = jest.fn().mockResolvedValueOnce({ acknowledged: true });
    const targetedStore = new MongoFleetEnrollmentOperationStore({
      db: { collection: jest.fn(() => ({ insertOne, findOne, updateOne })) },
    } as unknown as Connection);
    const targetAgentId = '11111111-1111-4111-8111-111111111111';

    const started = await targetedStore.begin({
      operationId: 'op-targeted',
      idempotencyHash: 'hash-1',
      fingerprint: 'fp-1',
      actorId: 'actor-1',
      nodeId: 'node-1',
      targetAgentId,
      createdAt: input.updatedAt,
    });
    expect(started.created).toBe(true);
    expect(started.operation.targetAgentId).toBe(targetAgentId);
    expect(insertOne).toHaveBeenCalledWith(
      expect.objectContaining({ targetAgentId }),
    );

    findOne.mockResolvedValueOnce({
      operationId: 'op-targeted',
      idempotencyHash: 'hash-1',
      fingerprint: 'fp-1',
      actorId: 'actor-1',
      nodeId: 'node-1',
      targetAgentId,
      status: 'REQUEST_PENDING',
    });
    await expect(
      targetedStore.findByIdempotencyHash('hash-1'),
    ).resolves.toMatchObject({ targetAgentId });
  });
});

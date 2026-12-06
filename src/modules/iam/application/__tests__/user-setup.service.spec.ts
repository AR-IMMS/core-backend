/* eslint-disable @typescript-eslint/unbound-method -- Jest matchers inspect mocked methods. */
/* eslint-disable @typescript-eslint/no-unsafe-assignment -- Jest asymmetric matchers are typed as any. */
import type { OutboxWriterPort, UnitOfWorkPort } from '@platform/events';
import type { HumanAuthStorePort } from '../ports/human-auth-store.port';
import type { UserSetupTokenStorePort } from '../ports/user-setup-token-store.port';
import {
  InvalidSetupTokenError,
  UserSetupService,
} from '../user-setup.service';

describe('UserSetupService', () => {
  test('consumes a setup token and atomically sets a password with an audit fact', async () => {
    const context = {} as Parameters<Parameters<UnitOfWorkPort['run']>[0]>[0];
    const users = makeUsers();
    const tokens = makeTokens();
    const append = jest
      .fn<
        ReturnType<OutboxWriterPort['append']>,
        Parameters<OutboxWriterPort['append']>
      >()
      .mockResolvedValue(undefined);
    const outbox: OutboxWriterPort = { append };
    const unitOfWork: UnitOfWorkPort = {
      run: jest.fn(async (operation) => operation(context)),
    };
    const service = makeService(users, tokens, outbox, unitOfWork);

    await service.completeSetup({
      token: 'raw-token',
      newPassword: 'strong password phrase',
    });

    expect(tokens.consume).toHaveBeenCalledWith(
      expect.any(String),
      new Date('2026-12-05T12:00:00.000Z'),
      context,
    );
    expect(users.updatePasswordWithAuditSequence).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        expectedSequence: 3,
        passwordHash: 'new-password-hash',
      }),
      context,
    );
    expect(outbox.append).toHaveBeenCalledWith(
      expect.objectContaining({
        resource: { type: 'iam.user', id: 'user-1', sequence: 4 },
        payload: expect.objectContaining({ action: 'iam.credential.changed' }),
      }),
      context,
    );
  });

  test('does not change credentials when the token is invalid', async () => {
    const users = makeUsers();
    const tokens = makeTokens();
    tokens.consume = jest.fn().mockResolvedValue(null);
    tokens.isPending = jest.fn().mockResolvedValue(false);
    const outbox = { append: jest.fn() };
    const service = makeService(users, tokens, outbox);

    await expect(
      service.completeSetup({
        token: 'invalid-token',
        newPassword: 'strong password phrase',
      }),
    ).rejects.toBeInstanceOf(InvalidSetupTokenError);
    expect(users.updatePasswordWithAuditSequence).not.toHaveBeenCalled();
    expect(outbox.append).not.toHaveBeenCalled();
  });

  test('resends by revoking the old token and writing new setup and audit facts atomically', async () => {
    const users = makeUsers();
    const tokens = makeTokens();
    const append = jest
      .fn<
        ReturnType<OutboxWriterPort['append']>,
        Parameters<OutboxWriterPort['append']>
      >()
      .mockResolvedValue(undefined);
    const outbox = { append };
    const unitOfWork: UnitOfWorkPort = {
      run: jest.fn(async (operation) => operation({} as never)),
    };
    const service = makeService(users, tokens, outbox, unitOfWork);

    await expect(
      service.resendSetupEmail({ actorUserId: 'admin-1', userId: 'user-1' }),
    ).resolves.toEqual({ expiresAt: new Date('2026-12-06T12:00:00.000Z') });

    expect(tokens.revokePendingForUser).toHaveBeenCalledWith(
      'user-1',
      new Date('2026-12-05T12:00:00.000Z'),
      expect.anything(),
    );
    expect(tokens.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        tokenHash: expect.any(String),
      }),
      expect.anything(),
    );
    expect(outbox.append).toHaveBeenCalledTimes(2);
    expect(append.mock.calls.map(([fact]) => fact.event_type)).toEqual([
      'iam.user.setup_requested',
      'audit.fact',
    ]);
  });

  test('does not issue setup emails for inactive or already initialized users', async () => {
    const users = makeUsers();
    users.findByUserId = jest.fn().mockResolvedValue({
      ...awaitedUser(),
      mustChangePassword: false,
    });
    const tokens = makeTokens();
    const outbox = { append: jest.fn() };
    const service = makeService(users, tokens, outbox);

    await expect(
      service.resendSetupEmail({ actorUserId: 'admin-1', userId: 'user-1' }),
    ).rejects.toThrow('Account is not available for initial setup');
    expect(tokens.create).not.toHaveBeenCalled();
    expect(outbox.append).not.toHaveBeenCalled();
  });
});

function makeService(
  users = makeUsers(),
  tokens = makeTokens(),
  outbox: OutboxWriterPort = {
    append: jest.fn().mockResolvedValue(undefined),
  },
  unitOfWork: UnitOfWorkPort = {
    run: jest.fn(async (operation) => operation({} as never)),
  },
) {
  return new UserSetupService(
    users,
    {
      hash: jest.fn().mockResolvedValue('new-password-hash'),
      verify: jest.fn(),
    },
    unitOfWork,
    outbox,
    tokens,
    { encrypt: jest.fn(), decrypt: jest.fn().mockReturnValue('raw-token') },
    true,
    86_400,
    () => new Date('2026-12-05T12:00:00.000Z'),
    () => 'setup-request-2',
  );
}

function makeUsers(): HumanAuthStorePort {
  return {
    findByIdentifier: jest.fn(),
    findByUserId: jest.fn().mockResolvedValue({
      userId: 'user-1',
      username: 'operator',
      email: 'operator@example.test',
      normalizedUsername: 'operator',
      normalizedEmail: 'operator@example.test',
      displayName: null,
      role: 'OPERATOR',
      status: 'ACTIVE',
      additionalPermissions: [],
      passwordHash: 'old-hash',
      mustChangePassword: true,
      auditSequence: 3,
    }),
    hasAnyItAdmin: jest.fn(),
    createInitialAdmin: jest.fn(),
    createProvisionedUser: jest.fn(),
    updatePasswordWithAuditSequence: jest.fn().mockResolvedValue(4),
    allocateAuditSequence: jest.fn(),
    updatePassword: jest.fn(),
  };
}

function makeTokens(): UserSetupTokenStorePort {
  return {
    isPending: jest.fn().mockResolvedValue(true),
    deleteForUser: jest.fn().mockResolvedValue(0),
    revokePendingForUser: jest.fn().mockResolvedValue(undefined),
    create: jest.fn().mockResolvedValue(undefined),
    findPendingDelivery: jest.fn(),
    markDelivered: jest.fn(),
    consume: jest.fn().mockResolvedValue('user-1'),
  };
}

function awaitedUser() {
  return {
    userId: 'user-1',
    username: 'operator',
    email: 'operator@example.test',
    normalizedUsername: 'operator',
    normalizedEmail: 'operator@example.test',
    displayName: null,
    role: 'OPERATOR' as const,
    status: 'ACTIVE' as const,
    additionalPermissions: [],
    passwordHash: 'old-hash',
    mustChangePassword: true,
    auditSequence: 3,
  };
}

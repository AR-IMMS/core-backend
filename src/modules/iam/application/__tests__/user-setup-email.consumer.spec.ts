/* eslint-disable @typescript-eslint/unbound-method -- Jest matchers inspect mocked methods. */
/* eslint-disable @typescript-eslint/no-unsafe-assignment -- Jest asymmetric matchers are typed as any. */
import type { MailTransportPort } from '@platform/email';
import { createUserSetupRequestedFact } from '../../contracts/user-setup-requested.fact';
import type { SetupTokenCipherPort } from '../ports/setup-token-cipher.port';
import type { UserSetupTokenStorePort } from '../ports/user-setup-token-store.port';
import { UserSetupEmailConsumer } from '../user-setup-email.consumer';

describe('UserSetupEmailConsumer', () => {
  test('renders escaped account data, sends a setup link and clears delivery secret', async () => {
    const now = new Date('2026-12-05T00:00:00.000Z');
    const expiresAt = new Date('2026-12-06T00:00:00.000Z');
    const tokens = makeTokens({
      setupRequestId: 'request-1',
      userId: 'user-1',
      email: 'operator@example.test',
      username: '<Operator & Co>',
      expiresAt,
      encryptedToken: { ciphertext: 'sealed', iv: 'iv', authTag: 'tag' },
    });
    const cipher: SetupTokenCipherPort = {
      decrypt: jest.fn().mockReturnValue('secret-token'),
      encrypt: jest.fn(),
    };
    const mail: MailTransportPort = {
      send: jest.fn().mockResolvedValue(undefined),
    };
    const consumer = new UserSetupEmailConsumer(
      tokens,
      cipher,
      mail,
      'https://app.example.test/account/setup?source=email',
      () => now,
    );
    const fact = createUserSetupRequestedFact({
      setupRequestId: 'request-1',
      userId: 'user-1',
      email: 'operator@example.test',
      username: '<Operator & Co>',
      expiresAt,
      occurredAt: now,
    });

    await consumer.handle(fact);

    expect(mail.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'operator@example.test',
        html: expect.stringContaining('&lt;Operator &amp; Co&gt;'),
      }),
    );
    expect(mail.send).toHaveBeenCalledWith(
      expect.objectContaining({
        html: expect.stringContaining(
          'https://app.example.test/account/setup?source=email&amp;token=secret-token',
        ),
      }),
    );
    expect(tokens.markDelivered).toHaveBeenCalledWith('request-1', now);
  });

  test('skips revoked, expired or already delivered setup requests', async () => {
    const tokens = makeTokens(null);
    const mail: MailTransportPort = { send: jest.fn() };
    const consumer = new UserSetupEmailConsumer(
      tokens,
      { decrypt: jest.fn(), encrypt: jest.fn() },
      mail,
      'https://app.example.test/setup',
    );
    const fact = createUserSetupRequestedFact({
      setupRequestId: 'request-1',
      userId: 'user-1',
      email: 'operator@example.test',
      username: 'operator',
      expiresAt: new Date('2026-12-06T00:00:00.000Z'),
      occurredAt: new Date('2026-12-05T00:00:00.000Z'),
    });

    await consumer.handle(fact);

    expect(mail.send).not.toHaveBeenCalled();
    expect(tokens.markDelivered).not.toHaveBeenCalled();
  });
});

function makeTokens(
  delivery: Awaited<ReturnType<UserSetupTokenStorePort['findPendingDelivery']>>,
): UserSetupTokenStorePort {
  return {
    isPending: jest.fn(),
    deleteForUser: jest.fn().mockResolvedValue(0),
    revokePendingForUser: jest.fn(),
    create: jest.fn(),
    findPendingDelivery: jest.fn().mockResolvedValue(delivery),
    markDelivered: jest.fn().mockResolvedValue(undefined),
    consume: jest.fn(),
  };
}

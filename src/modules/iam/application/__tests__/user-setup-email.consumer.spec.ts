/* eslint-disable @typescript-eslint/unbound-method -- Jest matchers inspect mocked methods. */
/* eslint-disable @typescript-eslint/no-unsafe-assignment -- Jest asymmetric matchers are typed as any. */
import type { MailTransportMessage, MailTransportPort } from '@platform/email';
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
    const send = jest
      .fn<Promise<void>, [MailTransportMessage]>()
      .mockResolvedValue(undefined);
    const mail: MailTransportPort = { send };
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
    const sentEmail = send.mock.calls[0]?.[0];
    expect(sentEmail.html).toContain('Hello &lt;Operator &amp; Co&gt;,');
    expect(sentEmail.html).toContain('Create my account');
    expect(sentEmail.html).toContain(
      'Create a password to finish setting it up.',
    );
    expect(sentEmail.html).toContain(
      'This link expires at December 6, 2026 at 12:00 AM UTC and can be used once.',
    );
    expect(sentEmail.html).toContain(
      'If you weren’t expecting this email, you can ignore it.',
    );
    expect(sentEmail.html).toContain('Contact your administrator.');
    expect(sentEmail.html).toContain('max-width:600px');
    expect(sentEmail.html).toContain('@media screen and (max-width:600px)');
    expect(sentEmail.html).toContain('class="email-illustration"');
    expect(sentEmail.html).toContain('transform:skewX(22deg)');
    expect(sentEmail.html).toContain('background-color:#e7e5ff');
    expect(sentEmail.text).toContain('Create your account:');
    expect(sentEmail.text).toContain(
      'Create a password to finish setting it up.',
    );
    expect(sentEmail.text).toContain(
      'This link expires at December 6, 2026 at 12:00 AM UTC and can be used once.',
    );
    expect(sentEmail.text).toContain('Need help? Contact your administrator.');
    expect(sentEmail.html).not.toContain('Choose your password');
    expect(sentEmail.text).not.toContain('Choose your password');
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

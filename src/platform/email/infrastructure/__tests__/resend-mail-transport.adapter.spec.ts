/* eslint-disable @typescript-eslint/no-unsafe-assignment -- Jest asymmetric matchers are typed as any. */
import { ResendMailTransportAdapter } from '../resend-mail-transport.adapter';

describe('ResendMailTransportAdapter', () => {
  test('sends through the Resend HTTP API with bearer auth and user-agent', async () => {
    const fetcher = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    const adapter = new ResendMailTransportAdapter(
      {
        apiKey: 're_test_key',
        from: 'Internal <no-reply@example.com>',
        timeoutMs: 5_000,
      },
      fetcher,
    );

    await adapter.send({
      to: 'user@example.com',
      subject: 'Set up your account',
      html: '<p>Choose a password</p>',
    });

    expect(fetcher).toHaveBeenCalledWith(
      'https://api.resend.com/emails',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer re_test_key',
          'Content-Type': 'application/json',
          'User-Agent': 'core-backend/1.0',
        }),
        body: JSON.stringify({
          from: 'Internal <no-reply@example.com>',
          to: ['user@example.com'],
          subject: 'Set up your account',
          html: '<p>Choose a password</p>',
        }),
      }),
    );
  });

  test('does not include a provider response body in the thrown error', async () => {
    const fetcher = jest.fn().mockResolvedValue({ ok: false, status: 401 });
    const adapter = new ResendMailTransportAdapter(
      {
        apiKey: 're_test_key',
        from: 'no-reply@example.com',
        timeoutMs: 5_000,
      },
      fetcher,
    );

    await expect(
      adapter.send({ to: 'user@example.com', subject: 'Setup', html: 'x' }),
    ).rejects.toMatchObject({ code: 'RESEND_AUTH_FAILED' });
  });
});

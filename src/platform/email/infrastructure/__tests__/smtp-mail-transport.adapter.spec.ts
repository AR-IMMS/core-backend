import { MailTransportFailure } from '../../application/ports/mail-transport.port';
import { SmtpMailTransportAdapter } from '../smtp-mail-transport.adapter';

describe('SmtpMailTransportAdapter', () => {
  test('sends the configured sender and rendered HTML through SMTP', async () => {
    const sendMail = jest.fn().mockResolvedValue({ messageId: 'message-1' });
    const adapter = new SmtpMailTransportAdapter(
      {
        host: 'smtp.example.test',
        port: 587,
        secure: false,
        from: 'Internal <no-reply@example.test>',
        timeoutMs: 5_000,
      },
      { sendMail },
    );

    await adapter.send({
      to: 'user@example.test',
      subject: 'Set up your account',
      html: '<p>Choose a password</p>',
      text: 'Choose a password',
    });

    expect(sendMail).toHaveBeenCalledWith({
      from: 'Internal <no-reply@example.test>',
      to: 'user@example.test',
      subject: 'Set up your account',
      html: '<p>Choose a password</p>',
      text: 'Choose a password',
    });
  });

  test('maps SMTP authentication errors to a safe retry code', async () => {
    const smtpError = Object.assign(new Error('secret server detail'), {
      code: 'EAUTH',
    });
    const adapter = new SmtpMailTransportAdapter(
      {
        host: 'smtp.example.test',
        port: 587,
        secure: false,
        from: 'no-reply@example.test',
        timeoutMs: 5_000,
      },
      {
        sendMail: jest.fn().mockRejectedValue(smtpError),
      },
    );

    await expect(
      adapter.send({ to: 'user@example.test', subject: 'Setup', html: 'x' }),
    ).rejects.toMatchObject<Partial<MailTransportFailure>>({
      code: 'SMTP_AUTH_FAILED',
    });
  });
});

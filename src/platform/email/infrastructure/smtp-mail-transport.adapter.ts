import nodemailer, { type Transporter } from 'nodemailer';

import {
  MailTransportFailure,
  type MailTransportMessage,
  type MailTransportPort,
} from '../application/ports/mail-transport.port';

export interface SmtpMailTransportConfig {
  readonly host: string;
  readonly port: number;
  readonly secure: boolean;
  readonly username?: string;
  readonly password?: string;
  readonly from: string;
  readonly timeoutMs: number;
}

/** Nodemailer adapter for any configured SMTP service. */
export class SmtpMailTransportAdapter implements MailTransportPort {
  private readonly transporter: Pick<Transporter, 'sendMail'>;

  constructor(
    private readonly config: SmtpMailTransportConfig,
    transporter?: Pick<Transporter, 'sendMail'>,
  ) {
    if (transporter) {
      this.transporter = transporter;
      return;
    }
    this.transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      ...(config.username === undefined || config.password === undefined
        ? {}
        : {
            auth: {
              user: config.username,
              pass: config.password,
            },
          }),
      connectionTimeout: config.timeoutMs,
      greetingTimeout: config.timeoutMs,
      socketTimeout: config.timeoutMs,
      logger: false,
      debug: false,
      transactionLog: false,
    });
  }

  async send(message: MailTransportMessage): Promise<void> {
    try {
      await this.transporter.sendMail({
        from: this.config.from,
        to: message.to,
        subject: message.subject,
        html: message.html,
        ...(message.text === undefined ? {} : { text: message.text }),
      });
    } catch (error) {
      throw new MailTransportFailure(smtpErrorCode(error));
    }
  }
}

function smtpErrorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return 'SMTP_DELIVERY_FAILED';
  }
  switch (error.code) {
    case 'EAUTH':
      return 'SMTP_AUTH_FAILED';
    case 'ETIMEDOUT':
    case 'ESOCKET':
      return 'SMTP_TIMEOUT';
    case 'ECONNECTION':
    case 'ECONNREFUSED':
    case 'ECONNRESET':
      return 'SMTP_CONNECTION_FAILED';
    default:
      return 'SMTP_DELIVERY_FAILED';
  }
}

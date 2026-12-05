export const MAIL_TRANSPORT_PORT = Symbol('MAIL_TRANSPORT_PORT');

export interface MailTransportMessage {
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text?: string;
}

/** Provider-neutral boundary for outbound email delivery. */
export interface MailTransportPort {
  send(message: MailTransportMessage): Promise<void>;
}

/** Error carrying only a stable, non-sensitive delivery code. */
export class MailTransportFailure extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'MailTransportFailure';
  }
}

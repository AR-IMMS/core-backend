import {
  MailTransportFailure,
  type MailTransportPort,
} from '../application/ports/mail-transport.port';

/** Keeps the application bootable without mail configuration; delivery fails visibly. */
export class DisabledMailTransportAdapter implements MailTransportPort {
  send(): Promise<void> {
    return Promise.reject(new MailTransportFailure('MAIL_TRANSPORT_DISABLED'));
  }
}

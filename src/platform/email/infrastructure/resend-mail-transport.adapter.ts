import {
  MailTransportFailure,
  type MailTransportMessage,
  type MailTransportPort,
} from '../application/ports/mail-transport.port';

export interface ResendMailTransportConfig {
  readonly apiKey: string;
  readonly from: string;
  readonly timeoutMs: number;
}

/** Direct HTTPS adapter for Resend; IAM depends only on MailTransportPort. */
export class ResendMailTransportAdapter implements MailTransportPort {
  constructor(
    private readonly config: ResendMailTransportConfig,
    private readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}

  async send(message: MailTransportMessage): Promise<void> {
    let response: Response;
    try {
      response = await this.fetcher('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          'Content-Type': 'application/json',
          'User-Agent': 'core-backend/1.0',
        },
        body: JSON.stringify({
          from: this.config.from,
          to: [message.to],
          subject: message.subject,
          html: message.html,
          ...(message.text === undefined ? {} : { text: message.text }),
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (error) {
      throw new MailTransportFailure(
        isTimeoutError(error) ? 'RESEND_TIMEOUT' : 'RESEND_NETWORK_FAILED',
      );
    }

    if (!response.ok)
      throw new MailTransportFailure(resendErrorCode(response.status));
  }
}

function resendErrorCode(status: number): string {
  if (status === 401 || status === 403) return 'RESEND_AUTH_FAILED';
  if (status === 429) return 'RESEND_RATE_LIMITED';
  if (status >= 500) return 'RESEND_UNAVAILABLE';
  return 'RESEND_REQUEST_REJECTED';
}

function isTimeoutError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    error.name === 'TimeoutError'
  );
}

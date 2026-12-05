import type { ConfigService } from '@nestjs/config';
import type { MailTransportPort } from '@platform/email';
import type { EventConsumerPort } from '@platform/events';
import {
  USER_SETUP_REQUESTED_EVENT_TYPE,
  USER_SETUP_REQUESTED_EVENT_VERSION,
  type UserSetupRequestedFact,
} from '../contracts/user-setup-requested.fact';
import type { SetupTokenCipherPort } from './ports/setup-token-cipher.port';
import type { UserSetupTokenStorePort } from './ports/user-setup-token-store.port';

const RETRY_DELAYS_MS = [3_000, 6_000, 12_000] as const;

/** IAM-owned asynchronous listener that renders and sends account setup email. */
export class UserSetupEmailConsumer implements EventConsumerPort<UserSetupRequestedFact> {
  readonly consumerId = 'iam-user-setup-email';
  readonly subscriptions = [
    {
      eventType: USER_SETUP_REQUESTED_EVENT_TYPE,
      eventVersion: USER_SETUP_REQUESTED_EVENT_VERSION,
    },
  ] as const;
  readonly retryPolicy = { maxAttempts: 4, retryDelaysMs: RETRY_DELAYS_MS };

  constructor(
    private readonly tokens: UserSetupTokenStorePort,
    private readonly cipher: SetupTokenCipherPort,
    private readonly mail: MailTransportPort,
    private readonly setupUrl: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async handle(fact: UserSetupRequestedFact): Promise<void> {
    if (
      fact.event_type !== USER_SETUP_REQUESTED_EVENT_TYPE ||
      fact.event_version !== USER_SETUP_REQUESTED_EVENT_VERSION
    ) {
      throw Object.assign(new Error('Unsupported user setup fact'), {
        code: 'SETUP_FACT_UNSUPPORTED',
      });
    }
    const payload = fact.payload;
    const delivery = await this.tokens.findPendingDelivery(
      payload.setup_request_id,
      this.now(),
    );
    if (!delivery) return;
    if (
      delivery.userId !== payload.user_id ||
      delivery.email !== payload.email ||
      delivery.username !== payload.username ||
      delivery.expiresAt.toISOString() !== payload.expires_at
    ) {
      throw Object.assign(
        new Error('User setup delivery does not match fact'),
        {
          code: 'SETUP_DELIVERY_MISMATCH',
        },
      );
    }

    const rawToken = this.cipher.decrypt(delivery.encryptedToken);
    const url = new URL(this.setupUrl);
    url.searchParams.set('token', rawToken);
    const link = url.toString();
    const name = escapeHtml(delivery.username);
    const expiresAt = escapeHtml(delivery.expiresAt.toISOString());
    await this.mail.send({
      to: delivery.email,
      subject: 'Set up your account',
      html: `<p>Hello ${name},</p><p><a href="${escapeHtml(link)}">Choose your password</a></p><p>This link expires at ${expiresAt} UTC and can be used once.</p>`,
      text: `Hello ${delivery.username},\n\nSet up your account: ${link}\n\nThis link expires at ${delivery.expiresAt.toISOString()} UTC and can be used once.`,
    });
    await this.tokens.markDelivered(payload.setup_request_id, this.now());
  }
}

export function createUserSetupEmailConsumer(input: {
  readonly tokens: UserSetupTokenStorePort;
  readonly cipher: SetupTokenCipherPort;
  readonly mail: MailTransportPort;
  readonly config: ConfigService;
}): UserSetupEmailConsumer {
  return new UserSetupEmailConsumer(
    input.tokens,
    input.cipher,
    input.mail,
    input.config.getOrThrow<string>('IAM_ACCOUNT_SETUP_URL'),
  );
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

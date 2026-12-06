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
    const username = escapeHtml(delivery.username);
    const expiresAt = escapeHtml(
      new Intl.DateTimeFormat('en-US', {
        dateStyle: 'long',
        timeStyle: 'short',
        timeZone: 'UTC',
      }).format(delivery.expiresAt),
    );
    await this.mail.send({
      to: delivery.email,
      subject: 'Your AR-IMMS work account is ready',
      html: renderSetupEmailHtml(username, escapeHtml(link), expiresAt),
      text: [
        `Hello ${delivery.username},`,
        '',
        'Your work account is ready. Create a password to finish setting it up.',
        '',
        `Create your account: ${link}`,
        '',
        `This link expires at ${expiresAt} UTC and can be used once.`,
        '',
        'If you weren’t expecting this email, you can ignore it.',
        '',
        'Need help? Contact your administrator.',
        '',
        'AR-IMMS • Internal tools made simple',
      ].join('\n'),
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

function renderSetupEmailHtml(
  username: string,
  link: string,
  expiresAt: string,
): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light">
    <title>Set up your AR-IMMS account</title>
    <style>
      @media screen and (max-width:600px) {
        .email-shell { width:100% !important; }
        .email-card { padding:28px 20px !important; }
        .email-title { font-size:28px !important; line-height:1.2 !important; }
        .email-button { display:block !important; box-sizing:border-box !important; text-align:center !important; }
        .email-outer { padding:20px 12px !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background-color:#f4f5fa;font-family:Arial,Helvetica,sans-serif;color:#20243a;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;">
      Your work account is ready. Create a password to finish setting it up.
    </div>
    <table role="presentation" class="email-outer" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;background-color:#f4f5fa;padding:40px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" class="email-shell" width="600" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;border:1px solid #e5e7f0;border-radius:14px;background-color:#ffffff;overflow:hidden;">
            <tr>
              <td style="height:5px;background-color:#5b50e6;font-size:0;line-height:0;">&nbsp;</td>
            </tr>
            <tr>
              <td class="email-card" style="padding:36px 40px 32px;">
                <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td width="34" height="34" align="center" valign="middle" style="width:34px;height:34px;border-radius:9px;background-color:#5b50e6;color:#ffffff;font-size:18px;font-weight:bold;">A</td>
                    <td style="padding-left:10px;color:#20243a;font-size:19px;font-weight:bold;letter-spacing:0.2px;">AR-IMMS</td>
                  </tr>
                </table>

                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td align="center" style="padding:40px 0 20px;">
                      <span style="display:inline-block;width:54px;height:54px;border-radius:50%;background-color:#eeecff;color:#5b50e6;text-align:center;font-size:30px;font-weight:bold;line-height:54px;">&#10003;</span>
                    </td>
                  </tr>
                </table>

                <h1 class="email-title" style="margin:0 0 28px;text-align:center;color:#20243a;font-size:32px;line-height:1.2;font-weight:700;">Set up your account</h1>
                <p style="margin:0 0 16px;color:#20243a;font-size:18px;line-height:1.5;font-weight:700;">Hello ${username},</p>
                <p style="margin:0 0 28px;color:#50546a;font-size:16px;line-height:1.65;">Your work account is ready. Create a password to finish setting it up.</p>

                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td align="center" style="padding:0 0 20px;">
                      <a class="email-button" href="${link}" style="display:inline-block;border-radius:8px;background-color:#5b50e6;padding:16px 28px;color:#ffffff;text-decoration:none;font-size:16px;line-height:20px;font-weight:700;">Create my account</a>
                    </td>
                  </tr>
                  <tr>
                    <td align="center" style="padding:0 0 28px;color:#686b80;font-size:14px;line-height:1.6;">This link expires at ${expiresAt} UTC and can be used once.</td>
                  </tr>
                </table>

                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr><td style="border-top:1px solid #e5e7f0;font-size:0;line-height:0;">&nbsp;</td></tr>
                </table>
                <p style="margin:24px 0 16px;color:#50546a;font-size:14px;line-height:1.6;">If you weren’t expecting this email, you can ignore it.</p>
                <p style="margin:0;color:#50546a;font-size:14px;line-height:1.6;"><strong style="color:#30344a;">Need help?</strong> Contact your administrator.</p>
              </td>
            </tr>
            <tr>
              <td align="center" style="background-color:#f7f7fc;padding:18px 20px;color:#686b80;font-size:13px;line-height:1.5;">AR-IMMS &bull; Internal tools made simple</td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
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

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
        .email-card { padding:32px 24px !important; }
        .email-title { font-size:30px !important; line-height:1.2 !important; }
        .email-button { display:block !important; box-sizing:border-box !important; text-align:center !important; }
        .email-outer { padding:20px 12px !important; }
        .email-illustration { width:100% !important; max-width:210px !important; }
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
              <td class="email-card" style="padding:44px 48px 40px;">
                <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td valign="middle">
                      <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                        <tr>
                          <td width="27" align="center" valign="middle" style="width:27px;">
                            <span style="display:inline-block;width:22px;height:52px;border-radius:3px;background-color:#5143df;transform:skewX(22deg);">&nbsp;</span>
                          </td>
                          <td width="5" style="width:5px;font-size:0;line-height:0;">&nbsp;</td>
                          <td width="20" align="center" valign="middle" style="width:20px;padding-top:16px;">
                            <span style="display:inline-block;width:17px;height:34px;border-radius:3px;background-color:#9a8cf5;transform:skewX(22deg);">&nbsp;</span>
                          </td>
                        </tr>
                      </table>
                    </td>
                    <td style="padding-left:16px;color:#17172f;font-size:28px;font-weight:bold;letter-spacing:0.2px;">AR-IMMS</td>
                  </tr>
                </table>

                <table role="presentation" class="email-illustration" width="210" cellspacing="0" cellpadding="0" border="0" style="width:210px;margin:34px auto 20px;">
                  <tr>
                    <td width="73%" style="width:73%;">&nbsp;</td>
                    <td width="27%" align="center" valign="bottom" style="width:27%;padding-bottom:8px;">
                      <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                        <tr><td align="center" style="height:17px;"><span style="display:inline-block;width:9px;height:24px;border-radius:8px;background-color:#9a8cf5;transform:rotate(25deg);">&nbsp;</span></td></tr>
                        <tr><td align="right" style="height:21px;"><span style="display:inline-block;width:11px;height:24px;border-radius:8px;background-color:#9a8cf5;transform:rotate(55deg);">&nbsp;</span></td></tr>
                        <tr><td align="right"><span style="display:inline-block;width:27px;height:8px;border-radius:8px;background-color:#9a8cf5;">&nbsp;</span></td></tr>
                      </table>
                    </td>
                  </tr>
                  <tr>
                    <td width="73%" valign="bottom" style="width:73%;">
                      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;height:150px;border-radius:19px;background-color:#e7e5ff;">
                        <tr>
                          <td align="center" valign="top" style="padding-top:19px;">
                            <span style="display:inline-block;width:31px;height:31px;border-radius:50%;background-color:#6d5bea;">&nbsp;</span>
                          </td>
                        </tr>
                        <tr>
                          <td align="center" valign="top" style="padding-top:4px;">
                            <span style="display:inline-block;width:62px;height:28px;border-radius:34px 34px 7px 7px;background-color:#6d5bea;">&nbsp;</span>
                          </td>
                        </tr>
                        <tr>
                          <td align="center" valign="top" style="padding-top:14px;">
                            <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                              <tr><td width="76" height="9" style="width:76px;height:9px;border-radius:8px;background-color:#a69af4;font-size:0;line-height:0;">&nbsp;</td></tr>
                              <tr><td height="7" style="height:7px;font-size:0;line-height:0;">&nbsp;</td></tr>
                              <tr><td width="55" height="9" style="width:55px;height:9px;border-radius:8px;background-color:#b5acf6;font-size:0;line-height:0;">&nbsp;</td></tr>
                            </table>
                          </td>
                        </tr>
                      </table>
                    </td>
                    <td width="27%" align="left" valign="bottom" style="width:27%;padding-bottom:0;">
                      <span style="position:relative;z-index:2;display:inline-block;width:74px;height:74px;margin-left:-30px;border:5px solid #ffffff;border-radius:50%;background-color:#5544df;color:#ffffff;text-align:center;font-size:40px;font-weight:normal;line-height:64px;">&#10003;</span>
                    </td>
                  </tr>
                  <tr>
                    <td colspan="2" align="center" style="padding-top:0;font-size:0;line-height:0;">
                      <span style="display:inline-block;width:188px;height:13px;border-radius:50%;background-color:#f0efff;">&nbsp;</span>
                    </td>
                  </tr>
                </table>
                <h1 class="email-title" style="margin:0 0 34px;text-align:center;color:#20243a;font-size:36px;line-height:1.2;font-weight:700;">Set up your account</h1>
                <p style="margin:0 0 18px;color:#20243a;font-size:19px;line-height:1.5;font-weight:700;">Hello ${username},</p>
                <p style="margin:0 0 36px;color:#50546a;font-size:17px;line-height:1.7;">Your work account is ready. Create a password to finish setting it up.</p>

                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr>
                    <td align="center" style="padding:0 0 24px;">
                      <a class="email-button" href="${link}" style="display:inline-block;border-radius:9px;background-color:#5b50e6;padding:18px 36px;color:#ffffff;text-decoration:none;font-size:17px;line-height:22px;font-weight:700;">Create my account</a>
                    </td>
                  </tr>
                  <tr>
                    <td align="center" style="padding:0 0 34px;color:#686b80;font-size:15px;line-height:1.7;">This link expires at ${expiresAt} UTC and can be used once.</td>
                  </tr>
                </table>

                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                  <tr><td style="border-top:1px solid #e5e7f0;font-size:0;line-height:0;">&nbsp;</td></tr>
                </table>
                <p style="margin:30px 0 18px;color:#50546a;font-size:15px;line-height:1.7;">If you weren’t expecting this email, you can ignore it.</p>
                <p style="margin:0;color:#50546a;font-size:15px;line-height:1.7;"><strong style="color:#30344a;">Need help?</strong> Contact your administrator.</p>
              </td>
            </tr>
            <tr>
              <td align="center" style="background-color:#f7f7fc;padding:22px 20px;color:#686b80;font-size:14px;line-height:1.5;">AR-IMMS &bull; Internal tools made simple</td>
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

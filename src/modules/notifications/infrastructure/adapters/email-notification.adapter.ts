import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  IAM_HUMAN_DIRECTORY_PORT,
  type HumanDirectoryPort,
} from '@modules/iam';
import {
  MAIL_TRANSPORT_PORT,
  MailTransportFailure,
  type MailTransportPort,
} from '@platform/email';
import type { NotificationChannel } from '../../domain/notification-channel';
import {
  NotificationDeliveryError,
  type NotificationChannelAdapter,
  type NotificationDeliveryReceipt,
  type NotificationMessage,
} from '../../application/ports/notification-channel-adapter.port';

@Injectable()
export class EmailNotificationAdapter implements NotificationChannelAdapter {
  readonly type = 'email' as const;

  constructor(
    @Inject(MAIL_TRANSPORT_PORT)
    private readonly mail: MailTransportPort,
    @Inject(IAM_HUMAN_DIRECTORY_PORT)
    private readonly directory: HumanDirectoryPort,
    @Optional() private readonly config?: ConfigService,
  ) {}

  isConfigured(): boolean {
    const driver =
      this.config?.get<string>('MAIL_DRIVER')?.trim().toLowerCase() ??
      'disabled';
    return driver !== '' && driver !== 'disabled';
  }

  async send(
    channel: NotificationChannel,
    message: NotificationMessage,
  ): Promise<NotificationDeliveryReceipt> {
    const recipients = new Set<string>(
      channel.recipients.emails
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    );
    if (channel.recipients.roleTargets.length > 0) {
      const users = await this.directory.listActiveByRoles(
        channel.recipients.roleTargets,
      );
      for (const user of users) {
        if (user.email) {
          recipients.add(user.email.trim().toLowerCase());
        }
      }
    }
    if (recipients.size === 0) {
      throw new NotificationDeliveryError(
        'EMAIL_NO_RECIPIENTS',
        false,
        `Channel "${channel.name}" resolved zero email recipients.`,
      );
    }

    const subject = `[AR-IMMS][${message.severity}] ${message.title}`;
    const lines = [
      message.title,
      '',
      `Severity: ${message.severity}`,
      `Event: ${message.eventType}`,
      ...(message.incidentId ? [`Incident: ${message.incidentId}`] : []),
      ...(message.assetRef ? [`Asset: ${message.assetRef}`] : []),
      ...(message.siteId ? [`Site: ${message.siteId}`] : []),
      `Occurred At: ${message.occurredAt}`,
      '',
      message.summary,
      ...(message.deepLinkUrl ? ['', `Open: ${message.deepLinkUrl}`] : []),
    ];
    const text = lines.join('\n');
    const html = `<div><p><strong>[${escapeHtml(message.severity)}] ${escapeHtml(message.title)}</strong></p><p>${escapeHtml(message.summary)}</p><ul><li>Event: ${escapeHtml(message.eventType)}</li>${message.incidentId ? `<li>Incident: ${escapeHtml(message.incidentId)}</li>` : ''}${message.assetRef ? `<li>Asset: ${escapeHtml(message.assetRef)}</li>` : ''}${message.siteId ? `<li>Site: ${escapeHtml(message.siteId)}</li>` : ''}<li>Occurred At: ${escapeHtml(message.occurredAt)}</li></ul>${message.deepLinkUrl ? `<p><a href="${escapeHtml(message.deepLinkUrl)}">View in AR-IMMS</a></p>` : ''}</div>`;

    try {
      for (const to of recipients) {
        await this.mail.send({ to, subject, text, html });
      }
      return { status: 'SENT' };
    } catch (error) {
      const code =
        error instanceof MailTransportFailure
          ? error.code
          : 'EMAIL_SEND_FAILED';
      throw new NotificationDeliveryError(code, true, code);
    }
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

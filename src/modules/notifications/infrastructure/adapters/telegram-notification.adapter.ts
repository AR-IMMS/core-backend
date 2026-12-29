import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  SECRET_PROVIDER_PORT,
  type SecretProviderPort,
} from '@platform/secrets';
import type { NotificationChannel } from '../../domain/notification-channel';
import {
  NotificationDeliveryError,
  type NotificationChannelAdapter,
  type NotificationDeliveryReceipt,
  type NotificationMessage,
} from '../../application/ports/notification-channel-adapter.port';

export type TelegramFetchFn = typeof fetch;
export const TELEGRAM_FETCH_FN = Symbol('TELEGRAM_FETCH_FN');

@Injectable()
export class TelegramNotificationAdapter implements NotificationChannelAdapter {
  readonly type = 'telegram' as const;

  constructor(
    @Optional() private readonly config?: ConfigService,
    @Optional()
    @Inject(TELEGRAM_FETCH_FN)
    private readonly fetchFn: TelegramFetchFn = fetch,
    @Optional()
    @Inject(SECRET_PROVIDER_PORT)
    private readonly secrets?: SecretProviderPort,
  ) {}

  private get botToken(): string | undefined {
    const token =
      this.secrets?.getSecret('TELEGRAM_BOT_TOKEN') ??
      this.config?.get<string>('TELEGRAM_BOT_TOKEN')?.trim();
    return token || undefined;
  }

  private get apiBaseUrl(): string {
    const base =
      this.config?.get<string>('TELEGRAM_API_BASE_URL')?.trim() ||
      'https://api.telegram.org';
    return base.replace(/\/+$/, '');
  }

  isConfigured(): boolean {
    return Boolean(this.botToken);
  }

  async send(
    channel: NotificationChannel,
    message: NotificationMessage,
  ): Promise<NotificationDeliveryReceipt> {
    const token = this.botToken;
    if (!token) {
      throw new NotificationDeliveryError(
        'TELEGRAM_NOT_CONFIGURED',
        false,
        'TELEGRAM_BOT_TOKEN is not configured.',
      );
    }
    const chatIds = channel.recipients.telegramChatIds
      .map((id) => id.trim())
      .filter(Boolean);
    if (chatIds.length === 0) {
      throw new NotificationDeliveryError(
        'TELEGRAM_NO_RECIPIENTS',
        false,
        `Channel "${channel.name}" has no Telegram chat IDs.`,
      );
    }

    const lines = [
      `<b>[${escapeTelegramHtml(message.severity)}] ${escapeTelegramHtml(message.title)}</b>`,
      escapeTelegramHtml(message.summary),
      `Event: <code>${escapeTelegramHtml(message.eventType)}</code>`,
      ...(message.incidentId
        ? [`Incident: <code>${escapeTelegramHtml(message.incidentId)}</code>`]
        : []),
      ...(message.assetRef
        ? [`Asset: <code>${escapeTelegramHtml(message.assetRef)}</code>`]
        : []),
      `At: ${escapeTelegramHtml(message.occurredAt)}`,
      ...(message.deepLinkUrl
        ? [
            `<a href="${escapeTelegramHtml(message.deepLinkUrl)}">Open in AR-IMMS</a>`,
          ]
        : []),
    ];
    const text = lines.join('\n');
    const endpoint = `${this.apiBaseUrl}/bot${token}/sendMessage`;

    let lastMessageId: string | undefined;
    for (const chatId of chatIds) {
      const response = await this.fetchFn(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500;
        throw new NotificationDeliveryError(
          `TELEGRAM_HTTP_${response.status}`,
          retryable,
          `Telegram API returned HTTP ${response.status}`,
        );
      }
      const body = (await response.json().catch(() => ({}))) as {
        result?: { message_id?: number };
      };
      if (body.result?.message_id !== undefined) {
        lastMessageId = String(body.result.message_id);
      }
    }
    return { status: 'SENT', providerMessageId: lastMessageId };
  }
}

function escapeTelegramHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

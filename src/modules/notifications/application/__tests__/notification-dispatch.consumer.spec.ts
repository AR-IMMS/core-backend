import type { ConfigService } from '@nestjs/config';
import type { HumanDirectoryPort } from '@modules/iam';
import type { MailTransportPort } from '@platform/email';
import {
  NOTIFICATION_DISPATCH_REQUESTED_EVENT_TYPE,
  NOTIFICATION_DISPATCH_REQUESTED_EVENT_VERSION,
} from '../../contracts';
import { EmailNotificationAdapter } from '../../infrastructure/adapters/email-notification.adapter';
import { TelegramNotificationAdapter } from '../../infrastructure/adapters/telegram-notification.adapter';
import { NotificationDispatchConsumer } from '../notification-dispatch.consumer';
import type { NotificationStorePort } from '../ports/notification-store.port';
import type { NotificationChannel } from '../../domain/notification-channel';

describe('Notifications adapters and dispatcher', () => {
  const baseChannel: NotificationChannel = {
    channelId: 'nch-1',
    name: 'Ops Email',
    type: 'email',
    enabled: true,
    recipients: {
      emails: ['oncall@example.test'],
      telegramChatIds: [],
      roleTargets: ['OPERATOR'],
    },
    routing: {
      eventTypes: ['incident.opened'],
      minSeverity: 'HIGH',
      siteIds: [],
    },
    cooldownSeconds: 900,
    createdBy: 'u-1',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it('EmailNotificationAdapter merges explicit emails and role_targets without duplicates', async () => {
    const sendMock = jest.fn().mockResolvedValue(undefined);
    const mail: MailTransportPort = { send: sendMock };
    const directory: HumanDirectoryPort = {
      getIdentity: jest.fn(),
      listActiveByRoles: jest
        .fn()
        .mockResolvedValue([
          { email: 'oncall@example.test' },
          { email: 'op2@example.test' },
        ]),
    };
    const config = { get: () => 'smtp' } as unknown as ConfigService;
    const adapter = new EmailNotificationAdapter(mail, directory, config);
    expect(adapter.isConfigured()).toBe(true);

    await adapter.send(baseChannel, {
      eventType: 'incident.opened',
      severity: 'CRITICAL',
      title: 'Disk full <sda>',
      summary: 'Usage 99%',
      incidentId: 'inc-1',
      occurredAt: '2026-12-28T00:00:00.000Z',
    });

    expect(sendMock).toHaveBeenCalledTimes(2);
  });

  it('TelegramNotificationAdapter escapes HTML and classifies 429 retryable vs 401 non-retryable', async () => {
    const config = {
      get: (k: string) =>
        k === 'TELEGRAM_BOT_TOKEN' ? 'tok-123' : 'https://api.telegram.org',
    } as unknown as ConfigService;
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ result: { message_id: 77 } }),
      })
      .mockResolvedValueOnce({ ok: false, status: 429 })
      .mockResolvedValueOnce({ ok: false, status: 401 });

    const adapter = new TelegramNotificationAdapter(config, fetchMock);
    const tgChannel: NotificationChannel = {
      ...baseChannel,
      type: 'telegram',
      recipients: { emails: [], telegramChatIds: ['-100123'], roleTargets: [] },
    };
    const receipt = await adapter.send(tgChannel, {
      eventType: 'incident.opened',
      severity: 'HIGH',
      title: 'CPU > 95% <host>',
      summary: 'Alert',
      occurredAt: '2026-12-28T00:00:00.000Z',
    });
    expect(receipt.providerMessageId).toBe('77');
    const firstCallInit = fetchMock.mock.calls[0] as [string, { body: string }];
    const sentPayload = JSON.parse(firstCallInit[1].body) as { text: string };
    expect(sentPayload.text).toContain('&lt;host&gt;');

    await expect(
      adapter.send(tgChannel, {
        eventType: 'incident.opened',
        severity: 'HIGH',
        title: 'Retry',
        summary: '429',
        occurredAt: '2026-12-28T00:00:00.000Z',
      }),
    ).rejects.toMatchObject({ retryable: true, code: 'TELEGRAM_HTTP_429' });

    await expect(
      adapter.send(tgChannel, {
        eventType: 'incident.opened',
        severity: 'HIGH',
        title: 'Auth',
        summary: '401',
        occurredAt: '2026-12-28T00:00:00.000Z',
      }),
    ).rejects.toMatchObject({ retryable: false, code: 'TELEGRAM_HTTP_401' });
  });

  it('NotificationDispatchConsumer deduplicates repeats inside cooldown window', async () => {
    const reservedKeys = new Set<string>();
    const store: NotificationStorePort = {
      listChannels: jest.fn(),
      listEnabledChannels: jest.fn().mockResolvedValue([baseChannel]),
      getChannel: jest.fn(),
      createChannel: jest.fn(),
      updateChannel: jest.fn(),
      deleteChannel: jest.fn(),
      tryRecordDelivery: jest.fn((rec) => {
        if (rec.dedupKey && reservedKeys.has(rec.dedupKey)) {
          return Promise.resolve({ reserved: false });
        }
        if (rec.dedupKey) reservedKeys.add(rec.dedupKey);
        return Promise.resolve({ reserved: true });
      }),
      finalizeDelivery: jest.fn().mockResolvedValue(undefined),
      listDeliveries: jest.fn(),
    };
    const adapter = {
      type: 'email' as const,
      isConfigured: () => true,
      send: jest.fn().mockResolvedValue({ status: 'SENT' }),
    };

    const consumer = new NotificationDispatchConsumer(store, [adapter]);
    const fact = {
      event_id: 'f-1',
      event_type: NOTIFICATION_DISPATCH_REQUESTED_EVENT_TYPE,
      event_version: NOTIFICATION_DISPATCH_REQUESTED_EVENT_VERSION,
      producer: 'incidents',
      occurred_at: '2026-12-28T00:00:00.000Z',
      resource: { type: 'incidents.incident', id: 'inc-1', sequence: 1 },
      payload: {
        event_type: 'incident.opened',
        severity: 'HIGH',
        title: 'Test',
        summary: 'Test',
        incident_id: 'inc-1',
        occurred_at: '2026-12-28T00:00:00.000Z',
      },
      context: {},
    };

    await consumer.handle(fact);
    await consumer.handle(fact);
    expect(adapter.send).toHaveBeenCalledTimes(1);
  });
});

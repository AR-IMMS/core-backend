import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { HEADERS_METADATA } from '@nestjs/common/constants';
import type { AuthenticatedHumanContext } from '@modules/iam';
import { RealtimeEventBusService } from '@platform/realtime';
import { firstValueFrom, take, toArray } from 'rxjs';
import { parseTopics, RealtimeController } from '../realtime.controller';

describe('RealtimeController & RealtimeEventBusService', () => {
  const principal = (perms: string[]): AuthenticatedHumanContext =>
    ({
      userId: 'u-1',
      username: 'op',
      role: 'OPERATOR',
      effectivePermissions: perms,
    }) as unknown as AuthenticatedHumanContext;

  it('validates and deduplicates requested topics', () => {
    expect(parseTopics(undefined)).toEqual(['incidents']);
    expect(parseTopics('incidents, maintenance, incidents')).toEqual([
      'incidents',
      'maintenance',
    ]);
    expect(() => parseTopics('unknown.topic')).toThrow(BadRequestException);
  });

  it('rejects subscribing to topics without required permission', () => {
    const controller = new RealtimeController(new RealtimeEventBusService());
    expect(() =>
      controller.stream(principal(['incident:read']), {
        topics: 'incidents,fleet.deployments',
      }),
    ).toThrow(ForbiddenException);
  });

  it('replays buffered events after Last-Event-ID and filters by topic', async () => {
    const bus = new RealtimeEventBusService();
    await bus.publish({
      event_id: 'e1',
      topic: 'incidents',
      type: 'incident.opened',
      occurred_at: '2026-12-28T00:00:00.000Z',
      payload: { n: 1 },
    });
    await bus.publish({
      event_id: 'e2',
      topic: 'maintenance',
      type: 'maintenance.window_created',
      occurred_at: '2026-12-28T00:00:01.000Z',
      payload: { n: 2 },
    });
    await bus.publish({
      event_id: 'e3',
      topic: 'incidents',
      type: 'incident.confirmed',
      occurred_at: '2026-12-28T00:00:02.000Z',
      payload: { n: 3 },
    });

    const controller = new RealtimeController(bus);
    const messages = await firstValueFrom(
      controller
        .stream(principal(['incident:read']), { topics: 'incidents' }, '1')
        .pipe(take(1), toArray()),
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]?.id).toBe('3');
    expect(messages[0]?.type).toBe('incident.confirmed');
  });

  it('sets anti-buffering SSE headers and emits an immediate heartbeat frame on connect', async () => {
    const streamDescriptor = Object.getOwnPropertyDescriptor(
      RealtimeController.prototype,
      'stream',
    );
    const headers = Reflect.getMetadata(
      HEADERS_METADATA,
      streamDescriptor?.value as object,
    ) as Array<{ name: string; value: string }>;
    expect(headers).toEqual(
      expect.arrayContaining([
        { name: 'Content-Type', value: 'text/event-stream; charset=utf-8' },
        { name: 'Cache-Control', value: 'no-cache, no-transform' },
        { name: 'X-Accel-Buffering', value: 'no' },
      ]),
    );

    const controller = new RealtimeController(new RealtimeEventBusService());
    const t0 = Date.now();
    const first = await firstValueFrom(
      controller.stream(principal(['fleet:read']), { topics: 'fleet.agents' }),
    );
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(first.type).toBe('heartbeat');
  });

  it('emits system.resync_required when Last-Event-ID is ahead of restarted in-memory seq or evicted', async () => {
    const bus = new RealtimeEventBusService();
    await bus.publish({
      event_id: 'e1',
      topic: 'maintenance',
      type: 'scheduling.window.created',
      occurred_at: '2026-12-28T00:00:00.000Z',
      payload: { window_id: 'win-1' },
    });

    const controller = new RealtimeController(bus);
    const first = await firstValueFrom(
      controller
        .stream(
          principal(['maintenance:read']),
          { topics: 'maintenance' },
          '999',
        )
        .pipe(take(1)),
    );
    expect(first.type).toBe('system.resync_required');
    expect(first.data).toMatchObject({
      topics: ['maintenance'],
      reason: 'cursor_evicted',
      requested_seq: 999,
    });
  });
});

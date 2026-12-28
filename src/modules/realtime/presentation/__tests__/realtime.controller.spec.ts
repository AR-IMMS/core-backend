import { BadRequestException, ForbiddenException } from '@nestjs/common';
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
});

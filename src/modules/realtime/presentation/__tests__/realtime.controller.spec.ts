import { EventEmitter } from 'node:events';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AuthenticatedHumanContext } from '@modules/iam';
import { RealtimeEventBusService } from '@platform/realtime';
import {
  formatSseFrame,
  parseTopics,
  RealtimeController,
} from '../realtime.controller';

function createMockSseIo(): {
  req: Request;
  res: Response;
  headers: Record<string, string>;
  chunks: string[];
  close: () => void;
} {
  const reqEmitter = new EventEmitter();
  const resEmitter = new EventEmitter();
  const headers: Record<string, string> = {};
  const chunks: string[] = [];
  const resObj = Object.assign(resEmitter, {
    writableEnded: false,
    status: jest.fn(),
    setHeader: jest.fn((name: string, value: string): unknown => {
      headers[name] = value;
      return resObj;
    }),
    flushHeaders: jest.fn(),
    write: jest.fn((chunk: string) => {
      chunks.push(chunk);
      return true;
    }),
    end: jest.fn(),
  });
  resObj.status.mockReturnValue(resObj);
  resObj.end.mockImplementation(() => {
    resObj.writableEnded = true;
  });
  return {
    req: reqEmitter as unknown as Request,
    res: resObj as unknown as Response,
    headers,
    chunks,
    close: () => reqEmitter.emit('close'),
  };
}

describe('RealtimeController & RealtimeEventBusService', () => {
  const principal = (perms: string[]): AuthenticatedHumanContext =>
    ({
      userId: 'u-1',
      username: 'op',
      role: 'OPERATOR',
      effectivePermissions: perms,
    }) as unknown as AuthenticatedHumanContext;

  it('formats heartbeat frames without id: while preserving JetStream id: sequences', () => {
    const heartbeatFrame = formatSseFrame({
      type: 'heartbeat',
      data: { timestamp: '2027-01-02T00:00:00.000Z' },
    });
    expect(heartbeatFrame).toContain('event: heartbeat\n');
    expect(heartbeatFrame).toContain(
      'data: {"timestamp":"2027-01-02T00:00:00.000Z"}\n\n',
    );
    expect(heartbeatFrame).not.toMatch(/^id:/m);

    const eventFrame = formatSseFrame({
      id: '73',
      type: 'agent.connectivity_changed',
      data: { agent_id: 'a-1' },
    });
    expect(eventFrame).toBe(
      'event: agent.connectivity_changed\nid: 73\ndata: {"agent_id":"a-1"}\n\n',
    );
  });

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
    const io = createMockSseIo();
    expect(() =>
      controller.stream(
        principal(['incident:read']),
        { topics: 'incidents,fleet.deployments' },
        io.req,
        io.res,
      ),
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
    const io = createMockSseIo();
    controller.stream(
      principal(['incident:read']),
      { topics: 'incidents' },
      io.req,
      io.res,
      '1',
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    io.close();

    const replayChunk = io.chunks.find((c) =>
      c.includes('event: incident.confirmed'),
    );
    expect(replayChunk).toContain('id: 3\n');
    expect(
      io.chunks.some((c) => c.includes('maintenance.window_created')),
    ).toBe(false);
  });

  it('sets anti-buffering SSE headers and emits an immediate heartbeat frame without id:', async () => {
    const controller = new RealtimeController(new RealtimeEventBusService());
    const io = createMockSseIo();
    const t0 = Date.now();
    controller.stream(
      principal(['fleet:read']),
      { topics: 'fleet.agents' },
      io.req,
      io.res,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    io.close();

    expect(Date.now() - t0).toBeLessThan(1000);
    expect(io.headers['Content-Type']).toBe('text/event-stream; charset=utf-8');
    expect(io.headers['Cache-Control']).toContain('no-store');
    expect(io.headers['Cache-Control']).toContain('no-transform');
    expect(io.headers['X-Accel-Buffering']).toBe('no');
    expect(io.chunks.length).toBeGreaterThanOrEqual(1);
    expect(io.chunks[0]).toContain('event: heartbeat\n');
    expect(io.chunks[0]).not.toMatch(/^id:/m);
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
    const io = createMockSseIo();
    controller.stream(
      principal(['maintenance:read']),
      { topics: 'maintenance' },
      io.req,
      io.res,
      '999',
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    io.close();

    expect(io.chunks[0]).toContain('event: system.resync_required\n');
    expect(io.chunks[0]).not.toMatch(/^id:/m);
    expect(io.chunks[0]).toContain('"reason":"cursor_evicted"');
    expect(io.chunks[0]).toContain('"requested_seq":999');
  });
});

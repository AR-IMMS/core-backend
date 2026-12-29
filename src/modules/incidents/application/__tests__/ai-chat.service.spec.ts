import type { ConfigService } from '@nestjs/config';
import { firstValueFrom, take, toArray } from 'rxjs';
import type {
  OutboxWriterPort,
  UnitOfWorkContext,
  UnitOfWorkPort,
} from '@platform/events';
import type {
  AiChatRunEventRecord,
  AiChatRunRecord,
  AiChatRunStatusPatch,
  AiChatSessionRecord,
  AiChatStorePort,
} from '../ai-chat-store.port';
import { AiChatForbiddenError, AiChatService } from '../ai-chat.service';

class InMemoryAiChatStore implements AiChatStorePort {
  sessions = new Map<string, AiChatSessionRecord>();
  runs = new Map<string, AiChatRunRecord>();

  createSession(session: AiChatSessionRecord): Promise<AiChatSessionRecord> {
    this.sessions.set(session.sessionId, { ...session });
    return Promise.resolve(session);
  }

  findSessionById(sessionId: string): Promise<AiChatSessionRecord | null> {
    return Promise.resolve(this.sessions.get(sessionId) ?? null);
  }

  listSessionsByOwner(
    ownerId: string,
    limit: number,
  ): Promise<readonly AiChatSessionRecord[]> {
    return Promise.resolve(
      [...this.sessions.values()]
        .filter((s) => s.ownerId === ownerId)
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
        .slice(0, limit),
    );
  }

  touchSession(
    sessionId: string,
    lastRunId: string,
    updatedAt: Date,
  ): Promise<void> {
    const existing = this.sessions.get(sessionId);
    if (existing) {
      this.sessions.set(sessionId, { ...existing, lastRunId, updatedAt });
    }
    return Promise.resolve();
  }

  createRun(run: AiChatRunRecord): Promise<AiChatRunRecord> {
    this.runs.set(run.runId, { ...run, events: [...run.events] });
    return Promise.resolve(run);
  }

  findRunById(runId: string): Promise<AiChatRunRecord | null> {
    return Promise.resolve(this.runs.get(runId) ?? null);
  }

  listRecentCompletedRuns(
    sessionId: string,
    limit: number,
  ): Promise<readonly AiChatRunRecord[]> {
    return Promise.resolve(
      [...this.runs.values()]
        .filter((r) => r.sessionId === sessionId && r.status === 'COMPLETED')
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(-limit),
    );
  }

  listSessionEventsAfter(
    sessionId: string,
    afterSeq: number,
    limit: number,
  ): Promise<readonly AiChatRunEventRecord[]> {
    const events: AiChatRunEventRecord[] = [];
    for (const run of this.runs.values()) {
      if (run.sessionId !== sessionId) continue;
      for (const e of run.events) {
        if (e.seq > afterSeq) events.push(e);
      }
    }
    return Promise.resolve(
      events.sort((a, b) => a.seq - b.seq).slice(0, limit),
    );
  }

  appendRunEvent(
    sessionId: string,
    runId: string,
    event: Omit<AiChatRunEventRecord, 'seq' | 'runId' | 'sessionId'>,
    updatedAt: Date,
  ): Promise<AiChatRunEventRecord> {
    const session = this.sessions.get(sessionId)!;
    const seq = session.nextEventSeq + 1;
    this.sessions.set(sessionId, { ...session, nextEventSeq: seq, updatedAt });
    const record: AiChatRunEventRecord = {
      seq,
      runId,
      sessionId,
      ...event,
    };
    const run = this.runs.get(runId)!;
    this.runs.set(runId, {
      ...run,
      events: [...run.events, record],
      updatedAt,
    });
    return Promise.resolve(record);
  }

  updateRunStatus(
    runId: string,
    patch: AiChatRunStatusPatch,
  ): Promise<AiChatRunRecord | null> {
    const run = this.runs.get(runId);
    if (!run) return Promise.resolve(null);
    const next: AiChatRunRecord = {
      ...run,
      status: patch.status,
      answer: patch.answer !== undefined ? patch.answer : run.answer,
      detectedIntent:
        patch.detectedIntent !== undefined
          ? patch.detectedIntent
          : run.detectedIntent,
      responsePayload:
        patch.responsePayload !== undefined
          ? patch.responsePayload
          : run.responsePayload,
      error: patch.error !== undefined ? patch.error : run.error,
      updatedAt: patch.updatedAt,
    };
    this.runs.set(runId, next);
    return Promise.resolve(next);
  }
}

describe('AiChatService', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function createHarness(env: Record<string, string | undefined> = {}) {
    const store = new InMemoryAiChatStore();
    const outboxEvents: unknown[] = [];
    const unitOfWork: UnitOfWorkPort = {
      run: async (fn) => fn({} as UnitOfWorkContext),
    };
    const outbox: OutboxWriterPort = {
      append: (event) => {
        outboxEvents.push(event);
        return Promise.resolve();
      },
    };
    let seq = 0;
    const config = {
      get: (key: string) =>
        key in env
          ? env[key]
          : (
              {
                SRE_AGENT_BASE_URL: 'http://sre-agent:18090',
                SRE_AGENT_DISPATCH_TOKEN: 'dispatch-secret',
                CORE_CALLBACK_BASE_URL: 'http://core-backend:18080',
              } as Record<string, string>
            )[key],
    } as unknown as ConfigService;

    const service = new AiChatService(
      store,
      unitOfWork,
      outbox,
      () => new Date('2026-12-30T00:00:00.000Z'),
      () => `id-${++seq}`,
      config,
    );
    return { service, store, outboxEvents };
  }

  it('creates a session, writes audit outbox event, and dispatches to sre-agent with callback URL', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      status: 202,
      text: () => Promise.resolve(''),
    });
    global.fetch = fetchMock;

    const { service, outboxEvents } = createHarness();
    const result = await service.submitChat({
      ownerId: 'user-1',
      ownerRole: 'OPERATOR',
      allowedPermissions: ['incident:read'],
      message: 'Kiểm tra node A có incident nào 30d qua?',
      requestId: 'req-123',
    });

    expect(result.status).toBe('QUEUED');
    expect(outboxEvents).toHaveLength(1);
    expect(outboxEvents[0]).toMatchObject({
      event_type: 'audit.fact',
      producer: 'incidents',
      payload: {
        actor: { type: 'user', id: 'user-1' },
        action: 'incidents.ai_chat.submitted',
      },
      context: { request_id: 'req-123' },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://sre-agent:18090/v1/chat');
    const body = JSON.parse(
      typeof init.body === 'string' ? init.body : '{}',
    ) as Record<string, unknown>;
    expect(body.event_callback_url).toBe(
      `http://core-backend:18080/api/v1/ai/runs/${result.run_id}/events`,
    );
    expect(body.allowed_permissions).toEqual(['incident:read']);
  });

  it('enforces owner isolation across submitChat, getRun, and streamSession', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      status: 202,
      text: () => Promise.resolve(''),
    });

    const { service } = createHarness();
    const created = await service.submitChat({
      ownerId: 'owner-a',
      ownerRole: 'OPERATOR',
      allowedPermissions: ['incident:read'],
      message: 'Investigate db-1',
    });

    await expect(
      service.submitChat({
        ownerId: 'user-b',
        ownerRole: 'OPERATOR',
        allowedPermissions: ['incident:read'],
        sessionId: created.session_id,
        message: 'Hijack session',
      }),
    ).rejects.toBeInstanceOf(AiChatForbiddenError);

    await expect(
      service.getRun(created.run_id, 'user-b'),
    ).rejects.toBeInstanceOf(AiChatForbiddenError);

    await expect(
      service.streamSession(created.session_id, 'user-b'),
    ).rejects.toBeInstanceOf(AiChatForbiddenError);
  });

  it('persists monotonic events, replays after Last-Event-ID, and completes run on answer.final', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      status: 202,
      text: () => Promise.resolve(''),
    });

    const { service } = createHarness();
    const created = await service.submitChat({
      ownerId: 'user-1',
      ownerRole: 'OPERATOR',
      allowedPermissions: ['incident:read'],
      message: 'Check node-b latency',
    });

    const ev2 = await service.ingestRunEvent(created.run_id, {
      event: 'tool_start',
      summary: 'Calling metrics tool',
      payload: { tool: 'query_prometheus' },
      timestamp: '2026-12-30T00:00:01Z',
    });
    const ev3 = await service.ingestRunEvent(created.run_id, {
      event: 'answer.final',
      summary: 'Done',
      payload: {
        answer: 'Node B experienced a brief CPU spike.',
        detected_intent: 'metric_health_check',
      },
      timestamp: '2026-12-30T00:00:02Z',
    });

    expect(ev2.seq).toBe(2);
    expect(ev3.seq).toBe(3);

    const run = await service.getRun(created.run_id, 'user-1');
    expect(run.status).toBe('COMPLETED');
    expect(run.answer).toBe('Node B experienced a brief CPU spike.');
    expect(run.detectedIntent).toBe('metric_health_check');

    const stream$ = await service.streamSession(
      created.session_id,
      'user-1',
      '1',
    );
    const replayed = await firstValueFrom(stream$.pipe(take(2), toArray()));
    expect(replayed.map((m) => m.id)).toEqual(['2', '3']);
    expect(replayed.map((m) => m.type)).toEqual(['tool_start', 'answer.final']);
  });

  it('marks run FAILED immediately when dispatch fails', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));

    const { service } = createHarness();
    const created = await service.submitChat({
      ownerId: 'user-1',
      ownerRole: 'OPERATOR',
      allowedPermissions: ['incident:read'],
      message: 'Check rack 1',
    });

    expect(created.status).toBe('FAILED');
    const run = await service.getRun(created.run_id, 'user-1');
    expect(run.status).toBe('FAILED');
    expect(run.error).toContain('ECONNREFUSED');
    expect(run.events.map((e) => e.event)).toEqual([
      'run.accepted',
      'run.failed',
    ]);
  });
});

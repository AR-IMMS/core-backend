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
    if (
      patch.onlyIfNonTerminal &&
      (run.status === 'COMPLETED' || run.status === 'FAILED')
    ) {
      return Promise.resolve(null);
    }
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

  it('creates a session, writes audit outbox event, and dispatches to /v1/chat/stream by default', async () => {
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
    expect(url).toBe('http://sre-agent:18090/v1/chat/stream');
    expect((init.headers as Record<string, string>).Accept).toBe(
      'text/event-stream',
    );
    const body = JSON.parse(
      typeof init.body === 'string' ? init.body : '{}',
    ) as Record<string, unknown>;
    expect(body.allowed_permissions).toEqual(['incident:read']);
  });

  it('falls back to legacy /v1/chat callback when /v1/chat/stream returns 404', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        status: 404,
        text: () => Promise.resolve('Not Found'),
      })
      .mockResolvedValueOnce({
        status: 202,
        text: () => Promise.resolve(''),
      });
    global.fetch = fetchMock;

    const { service } = createHarness();
    const result = await service.submitChat({
      ownerId: 'user-1',
      ownerRole: 'OPERATOR',
      allowedPermissions: ['incident:read'],
      message: 'Kiểm tra fallback',
    });

    expect(result.status).toBe('QUEUED');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      'http://sre-agent:18090/v1/chat/stream',
    );
    const [legacyUrl, legacyInit] = fetchMock.mock.calls[1] as [
      string,
      RequestInit,
    ];
    expect(legacyUrl).toBe('http://sre-agent:18090/v1/chat');
    const body = JSON.parse(
      typeof legacyInit.body === 'string' ? legacyInit.body : '{}',
    ) as Record<string, unknown>;
    expect(body.event_callback_url).toBe(
      `http://core-backend:18080/api/v1/ai/runs/${result.run_id}/events`,
    );
  });

  it('relays SSE token/thinking deltas live without persisting them and handles split UTF-8 chunks', async () => {
    const encoder = new TextEncoder();
    const fullSse = [
      'event: run_start\n',
      'data: {"event":"run_start","summary":"Analyzing","payload":{"intent":"incident_history"},"timestamp":"2026-12-30T00:00:01Z"}\n\n',
      ': keepalive\n\n',
      'event: thinking.delta\n',
      'data: {"event":"thinking.delta","summary":"","payload":{"turn":1,"delta":"Đang kiểm tra lịch sử."},"timestamp":"2026-12-30T00:00:01Z"}\n\n',
      'event: tool_start\n',
      'data: {"event":"tool_start","summary":"Calling tool","payload":{"call_id":"c1","tool":"list_node_incidents","args_preview":{"asset_ref":"node:a"}},"timestamp":"2026-12-30T00:00:01Z"}\n\n',
      'event: tool_end\n',
      'data: {"event":"tool_end","summary":"Done","payload":{"call_id":"c1","tool":"list_node_incidents","ok":true,"duration_ms":42,"result_summary":"Tìm thấy 1 sự cố"},"timestamp":"2026-12-30T00:00:02Z"}\n\n',
      'event: answer.delta\n',
      'data: {"event":"answer.delta","summary":"","payload":{"turn":2,"delta":"Có 1 sự cố trên node:a."},"timestamp":"2026-12-30T00:00:02Z"}\n\n',
      'event: answer.final\n',
      'data: {"event":"answer.final","summary":"Hoàn tất","payload":{"answer":"Có 1 sự cố trên node:a.","detected_intent":"incident_history"},"timestamp":"2026-12-30T00:00:03Z"}\n\n',
    ].join('');
    const bytes = encoder.encode(fullSse);

    // Delay stream start until after SSE subscriber attaches so live deltas are observed.
    let releaseStream!: () => void;
    const streamGate = new Promise<void>((resolve) => {
      releaseStream = resolve;
    });

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        await streamGate;
        // Split right through multi-byte Vietnamese UTF-8 and SSE frame delimiters.
        for (let i = 0; i < bytes.length; i += 7) {
          controller.enqueue(bytes.slice(i, i + 7));
          await Promise.resolve();
        }
        controller.close();
      },
    });

    global.fetch = jest.fn().mockResolvedValue({
      status: 200,
      body: stream,
      text: () => Promise.resolve(''),
    });

    const { service } = createHarness();
    const created = await service.submitChat({
      ownerId: 'user-1',
      ownerRole: 'OPERATOR',
      allowedPermissions: ['incident:read'],
      message: 'node:a có sự cố gì?',
    });

    const sse$ = await service.streamSession(created.session_id, 'user-1', '0');
    const seen: Array<{ id?: string | number; type?: string; data?: unknown }> =
      [];
    const done = new Promise<void>((resolve) => {
      const sub = sse$.subscribe((msg) => {
        seen.push(msg);
        if (msg.type === 'answer.final') {
          sub.unsubscribe();
          resolve();
        }
      });
    });
    // Allow replay promise microtask to finish before emitting live frames.
    await Promise.resolve();
    await Promise.resolve();
    releaseStream();
    await done;

    const eventTypes = seen.map((m) => m.type);
    expect(eventTypes).toEqual([
      'run.accepted',
      'run_start',
      'thinking.delta',
      'tool_start',
      'tool_end',
      'answer.delta',
      'answer.final',
    ]);

    const thinkingMsg = seen.find((m) => m.type === 'thinking.delta')!;
    const deltaMsg = seen.find((m) => m.type === 'answer.delta')!;
    expect(thinkingMsg.id).toBeUndefined();
    expect(deltaMsg.id).toBeUndefined();
    expect(
      (thinkingMsg.data as { payload: { delta: string } }).payload.delta,
    ).toBe('Đang kiểm tra lịch sử.');
    expect(
      (deltaMsg.data as { payload: { delta: string } }).payload.delta,
    ).toBe('Có 1 sự cố trên node:a.');

    const run = await service.getRun(created.run_id, 'user-1');
    expect(run.status).toBe('COMPLETED');
    expect(run.answer).toBe('Có 1 sự cố trên node:a.');
    // Only durable milestones are stored in MongoDB — zero delta spam.
    expect(run.events.map((e) => e.event)).toEqual([
      'run.accepted',
      'run_start',
      'tool_start',
      'tool_end',
      'answer.final',
    ]);
    expect(run.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);

    // Reconnect replay after seq=2 returns persisted milestones cleanly.
    const replay$ = await service.streamSession(
      created.session_id,
      'user-1',
      '2',
    );
    const replayed = await firstValueFrom(replay$.pipe(take(3), toArray()));
    expect(replayed.map((m) => m.id)).toEqual(['3', '4', '5']);
    expect(replayed.map((m) => m.type)).toEqual([
      'tool_start',
      'tool_end',
      'answer.final',
    ]);
    service.onModuleDestroy();
  });

  it('marks run FAILED when SSE stream closes before terminal event', async () => {
    const encoder = new TextEncoder();
    const truncated = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'event: run_start\ndata: {"event":"run_start","summary":"Start","payload":{},"timestamp":"2026-12-30T00:00:01Z"}\n\n',
          ),
        );
        controller.close();
      },
    });
    global.fetch = jest.fn().mockResolvedValue({
      status: 200,
      body: truncated,
      text: () => Promise.resolve(''),
    });

    const { service } = createHarness();
    const created = await service.submitChat({
      ownerId: 'user-1',
      ownerRole: 'OPERATOR',
      allowedPermissions: ['incident:read'],
      message: 'Interrupted stream',
    });

    // Wait briefly for background stream pump to finish and record synthetic run.failed.
    for (let i = 0; i < 20; i++) {
      const r = await service.getRun(created.run_id, 'user-1');
      if (r.status === 'FAILED') break;
      await new Promise((res) => setTimeout(res, 10));
    }

    const run = await service.getRun(created.run_id, 'user-1');
    expect(run.status).toBe('FAILED');
    expect(run.events.map((e) => e.event)).toEqual([
      'run.accepted',
      'run_start',
      'run.failed',
    ]);
    service.onModuleDestroy();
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

  it('marks run FAILED immediately when dispatch fails and emits failed audit fact', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));

    const { service, outboxEvents } = createHarness();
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
    expect(outboxEvents).toHaveLength(2);
    expect(outboxEvents[1]).toMatchObject({
      resource: {
        type: 'incidents.ai_chat_run',
        id: created.run_id,
        sequence: 2,
      },
      payload: {
        actor: { type: 'system', id: 'core-backend' },
        action: 'incidents.ai_chat.failed',
      },
    });
  });

  it('ignores duplicate terminal callbacks and emits terminal audit fact once', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      status: 202,
      text: () => Promise.resolve(''),
    });

    const { service, outboxEvents } = createHarness();
    const created = await service.submitChat({
      ownerId: 'user-1',
      ownerRole: 'OPERATOR',
      allowedPermissions: ['incident:read'],
      message: 'Summarize node-a outage',
    });

    const first = await service.ingestRunEvent(created.run_id, {
      event: 'answer.final',
      summary: 'Final answer',
      payload: {
        answer: 'Disk full on /var/lib/postgresql.',
        detected_intent: 'incident_investigation',
      },
      timestamp: '2026-12-30T00:00:02Z',
    });
    const dupAnswer = await service.ingestRunEvent(created.run_id, {
      event: 'answer.final',
      summary: 'Duplicate answer',
      payload: {
        answer: 'SHOULD NOT OVERWRITE',
        detected_intent: 'other',
      },
      timestamp: '2026-12-30T00:00:03Z',
    });
    const lateFail = await service.ingestRunEvent(created.run_id, {
      event: 'run.failed',
      summary: 'Late error',
      payload: { error: 'timeout' },
      timestamp: '2026-12-30T00:00:04Z',
    });

    expect(first.seq).toBe(2);
    expect(dupAnswer).toEqual({ accepted: true, seq: 2 });
    expect(lateFail).toEqual({ accepted: true, seq: 2 });

    const run = await service.getRun(created.run_id, 'user-1');
    expect(run.status).toBe('COMPLETED');
    expect(run.answer).toBe('Disk full on /var/lib/postgresql.');
    expect(run.events).toHaveLength(2);

    expect(outboxEvents).toHaveLength(2);
    expect(outboxEvents[1]).toMatchObject({
      event_type: 'audit.fact',
      producer: 'incidents',
      resource: {
        type: 'incidents.ai_chat_run',
        id: created.run_id,
        sequence: 2,
      },
      payload: {
        actor: { type: 'service', id: 'sre-agent' },
        action: 'incidents.ai_chat.completed',
      },
    });
  });

  it('buffers live events while replay is in flight to avoid SSE gaps or duplicates', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      status: 202,
      text: () => Promise.resolve(''),
    });

    const { service, store } = createHarness();
    const created = await service.submitChat({
      ownerId: 'user-1',
      ownerRole: 'OPERATOR',
      allowedPermissions: ['incident:read'],
      message: 'Check kafka lag',
    });

    const initialReplay = await store.listSessionEventsAfter(
      created.session_id,
      0,
      200,
    );
    let resolveReplay!: (events: readonly AiChatRunEventRecord[]) => void;
    jest.spyOn(store, 'listSessionEventsAfter').mockImplementationOnce(
      () =>
        new Promise<readonly AiChatRunEventRecord[]>((resolve) => {
          resolveReplay = resolve;
        }),
    );

    const stream$ = await service.streamSession(
      created.session_id,
      'user-1',
      '0',
    );
    const receivedIds: string[] = [];
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const sub = stream$.subscribe((msg) => {
      if (typeof msg.id === 'string') {
        receivedIds.push(msg.id);
        if (receivedIds.length === 2) {
          resolveDone();
        }
      }
    });

    // Emit a live event (seq 2) while replay (seq 1) is still unresolved.
    await service.ingestRunEvent(created.run_id, {
      event: 'tool_start',
      summary: 'Querying Prometheus',
      payload: { tool: 'query_prometheus' },
      timestamp: '2026-12-30T00:00:01Z',
    });
    expect(receivedIds).toEqual([]);

    // Resolve replay with seq 1; expect seq 1 followed by buffered seq 2.
    resolveReplay(initialReplay);
    await done;
    sub.unsubscribe();

    expect(receivedIds).toEqual(['1', '2']);
  });

  it('allows only one concurrent terminal callback to win CAS and write audit fact', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      status: 202,
      text: () => Promise.resolve(''),
    });

    const { service, outboxEvents } = createHarness();
    const created = await service.submitChat({
      ownerId: 'user-1',
      ownerRole: 'OPERATOR',
      allowedPermissions: ['incident:read'],
      message: 'Race test',
    });

    await Promise.all([
      service.ingestRunEvent(created.run_id, {
        event: 'answer.final',
        summary: 'Final',
        payload: { answer: 'Winner answer', detected_intent: 'qa' },
        timestamp: '2026-12-30T00:00:02Z',
      }),
      service.ingestRunEvent(created.run_id, {
        event: 'run.failed',
        summary: 'Error',
        payload: { error: 'Late failure' },
        timestamp: '2026-12-30T00:00:02Z',
      }),
    ]);

    const run = await service.getRun(created.run_id, 'user-1');
    expect(run.status).toBe('COMPLETED');
    expect(run.events).toHaveLength(2);
    expect(outboxEvents).toHaveLength(2);
    expect(outboxEvents[1]).toMatchObject({
      payload: { action: 'incidents.ai_chat.completed' },
    });
  });

  it('emits failed audit fact on run.failed and ignores subsequent answer.final', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      status: 202,
      text: () => Promise.resolve(''),
    });

    const { service, outboxEvents } = createHarness();
    const created = await service.submitChat({
      ownerId: 'user-1',
      ownerRole: 'OPERATOR',
      allowedPermissions: ['incident:read'],
      message: 'Fail test',
    });

    const failRes = await service.ingestRunEvent(created.run_id, {
      event: 'run.failed',
      summary: 'Boom',
      payload: { error: 'agent timeout' },
      timestamp: '2026-12-30T00:00:02Z',
    });
    const dupFail = await service.ingestRunEvent(created.run_id, {
      event: 'run.failed',
      summary: 'Boom 2',
      payload: { error: 'duplicate' },
      timestamp: '2026-12-30T00:00:03Z',
    });
    const lateWin = await service.ingestRunEvent(created.run_id, {
      event: 'answer.final',
      summary: 'Too late',
      payload: { answer: 'Should be ignored' },
      timestamp: '2026-12-30T00:00:04Z',
    });

    expect(failRes.seq).toBe(2);
    expect(dupFail).toEqual({ accepted: true, seq: 2 });
    expect(lateWin).toEqual({ accepted: true, seq: 2 });
    expect(outboxEvents).toHaveLength(2);
    expect(outboxEvents[1]).toMatchObject({
      payload: {
        actor: { type: 'service', id: 'sre-agent' },
        action: 'incidents.ai_chat.failed',
      },
    });
  });

  it('forwards replay errors and ignores resolved replay after unsubscribe', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      status: 202,
      text: () => Promise.resolve(''),
    });

    const { service, store } = createHarness();
    const created = await service.submitChat({
      ownerId: 'user-1',
      ownerRole: 'OPERATOR',
      allowedPermissions: ['incident:read'],
      message: 'Replay error test',
    });

    jest
      .spyOn(store, 'listSessionEventsAfter')
      .mockRejectedValueOnce(new Error('mongo unavailable'));

    const errStream$ = await service.streamSession(
      created.session_id,
      'user-1',
      '0',
    );
    await expect(
      new Promise<void>((resolve, reject) => {
        errStream$.subscribe({ complete: resolve, error: reject });
      }),
    ).rejects.toThrow('mongo unavailable');

    let resolveLate!: (events: readonly AiChatRunEventRecord[]) => void;
    jest.spyOn(store, 'listSessionEventsAfter').mockImplementationOnce(
      () =>
        new Promise<readonly AiChatRunEventRecord[]>((resolve) => {
          resolveLate = resolve;
        }),
    );
    const stream2$ = await service.streamSession(
      created.session_id,
      'user-1',
      '0',
    );
    const seen: string[] = [];
    const sub2 = stream2$.subscribe((m) => {
      if (typeof m.id === 'string') seen.push(m.id);
    });
    sub2.unsubscribe();
    resolveLate([
      {
        seq: 1,
        runId: created.run_id,
        sessionId: created.session_id,
        event: 'run.accepted',
        summary: 'accepted',
        payload: {},
        timestamp: '2026-12-30T00:00:00Z',
      },
    ]);
    await Promise.resolve();
    expect(seen).toEqual([]);
  });
});

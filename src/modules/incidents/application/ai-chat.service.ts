import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type MessageEvent,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
  OUTBOX_WRITER_PORT,
  UNIT_OF_WORK_PORT,
  type OutboxWriterPort,
  type UnitOfWorkPort,
} from '@platform/events';
import { interval, Observable, Subject } from 'rxjs';
import {
  AI_CHAT_STORE,
  type AiChatRunEventRecord,
  type AiChatRunRecord,
  type AiChatSessionRecord,
  type AiChatStorePort,
} from './ai-chat-store.port';
import { INCIDENT_CLOCK, INCIDENT_ID_GENERATOR } from './incident-store.token';

export class AiChatNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiChatNotFoundError';
  }
}

export class AiChatForbiddenError extends Error {
  constructor(message = 'You do not have access to this AI chat resource.') {
    super(message);
    this.name = 'AiChatForbiddenError';
  }
}

export interface SubmitAiChatCommand {
  readonly ownerId: string;
  readonly ownerRole: string;
  readonly allowedPermissions: readonly string[];
  readonly sessionId?: string;
  readonly message: string;
  readonly contextHints?: Record<string, unknown>;
  readonly requestId?: string;
}

export interface SubmitAiChatResult {
  readonly run_id: string;
  readonly session_id: string;
  readonly status: AiChatRunRecord['status'];
}

export interface IncomingAiChatEvent {
  readonly event: string;
  readonly summary: string;
  readonly payload: Record<string, unknown>;
  readonly timestamp: string;
}

@Injectable()
export class AiChatService {
  private readonly logger = new Logger(AiChatService.name);
  private readonly sessionStreams = new Map<
    string,
    Subject<AiChatRunEventRecord>
  >();

  constructor(
    @Inject(AI_CHAT_STORE) private readonly store: AiChatStorePort,
    @Inject(UNIT_OF_WORK_PORT) private readonly unitOfWork: UnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT) private readonly outbox: OutboxWriterPort,
    @Inject(INCIDENT_CLOCK)
    private readonly now: () => Date = () => new Date(),
    @Inject(INCIDENT_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
    @Optional()
    @Inject(ConfigService)
    private readonly config?: ConfigService,
  ) {}

  async submitChat(cmd: SubmitAiChatCommand): Promise<SubmitAiChatResult> {
    const timestamp = this.now();
    const runId = this.generateId();

    const { session, run } = await this.unitOfWork.run(async (context) => {
      let targetSession: AiChatSessionRecord;
      if (cmd.sessionId) {
        const existing = await this.store.findSessionById(
          cmd.sessionId,
          context,
        );
        if (!existing) {
          throw new AiChatNotFoundError(
            `AI chat session '${cmd.sessionId}' was not found.`,
          );
        }
        if (existing.ownerId !== cmd.ownerId) {
          throw new AiChatForbiddenError();
        }
        targetSession = existing;
      } else {
        targetSession = await this.store.createSession(
          {
            sessionId: this.generateId(),
            ownerId: cmd.ownerId,
            title: deriveSessionTitle(cmd.message),
            lastRunId: null,
            nextEventSeq: 0,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
          context,
        );
      }

      const createdRun = await this.store.createRun(
        {
          runId,
          sessionId: targetSession.sessionId,
          ownerId: cmd.ownerId,
          status: 'QUEUED',
          message: cmd.message,
          answer: null,
          detectedIntent: null,
          responsePayload: null,
          error: null,
          events: [],
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        context,
      );

      await this.store.touchSession(
        targetSession.sessionId,
        createdRun.runId,
        timestamp,
        context,
      );

      await this.outbox.append(
        {
          event_id: this.generateId(),
          event_type: AUDIT_FACT_EVENT_TYPE,
          event_version: AUDIT_FACT_EVENT_VERSION_V2,
          producer: 'incidents',
          occurred_at: timestamp.toISOString(),
          resource: {
            type: 'incidents.ai_chat_run',
            id: createdRun.runId,
            sequence: 1,
          },
          payload: {
            actor: { type: 'user', id: cmd.ownerId },
            action: 'incidents.ai_chat.submitted',
            changes: [
              {
                field: 'session_id',
                before: null,
                after: targetSession.sessionId,
              },
              { field: 'status', before: null, after: 'QUEUED' },
            ],
          },
          context: cmd.requestId ? { request_id: cmd.requestId } : {},
        },
        context,
      );

      return { session: targetSession, run: createdRun };
    });

    const acceptedEvent = await this.store.appendRunEvent(
      session.sessionId,
      run.runId,
      {
        event: 'run.accepted',
        summary: 'Đã tiếp nhận yêu cầu.',
        payload: { run_id: run.runId, session_id: session.sessionId },
        timestamp: timestamp.toISOString(),
      },
      timestamp,
    );
    this.emitToSession(session.sessionId, acceptedEvent);

    const recentRuns = await this.store.listRecentCompletedRuns(
      session.sessionId,
      8,
    );
    const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const prev of recentRuns) {
      history.push({ role: 'user', content: prev.message.slice(0, 8000) });
      if (prev.answer) {
        history.push({
          role: 'assistant',
          content: prev.answer.slice(0, 8000),
        });
      }
    }

    const dispatched = await this.dispatchToSreAgent(run, cmd, history);
    if (!dispatched.ok) {
      const failTime = this.now();
      const failedEvent = await this.unitOfWork.run(async (context) => {
        const updated = await this.store.updateRunStatus(
          run.runId,
          {
            status: 'FAILED',
            error: dispatched.error,
            updatedAt: failTime,
            onlyIfNonTerminal: true,
          },
          context,
        );
        if (!updated) {
          return null;
        }
        const ev = await this.store.appendRunEvent(
          session.sessionId,
          run.runId,
          {
            event: 'run.failed',
            summary: 'Không thể gửi yêu cầu tới SRE Agent.',
            payload: { error: dispatched.error },
            timestamp: failTime.toISOString(),
          },
          failTime,
          context,
        );
        await this.outbox.append(
          {
            event_id: this.generateId(),
            event_type: AUDIT_FACT_EVENT_TYPE,
            event_version: AUDIT_FACT_EVENT_VERSION_V2,
            producer: 'incidents',
            occurred_at: failTime.toISOString(),
            resource: {
              type: 'incidents.ai_chat_run',
              id: run.runId,
              sequence: 2,
            },
            payload: {
              actor: { type: 'system', id: 'core-backend' },
              action: 'incidents.ai_chat.failed',
              changes: [
                { field: 'status', before: run.status, after: 'FAILED' },
                {
                  field: 'error',
                  before: null,
                  after: dispatched.error.slice(0, 500),
                },
              ],
            },
            context: cmd.requestId ? { request_id: cmd.requestId } : {},
          },
          context,
        );
        return ev;
      });
      if (failedEvent) {
        this.emitToSession(session.sessionId, failedEvent);
      }
      return {
        run_id: run.runId,
        session_id: session.sessionId,
        status: 'FAILED',
      };
    }

    return {
      run_id: run.runId,
      session_id: session.sessionId,
      status: 'QUEUED',
    };
  }

  async ingestRunEvent(
    runId: string,
    incoming: IncomingAiChatEvent,
  ): Promise<{ accepted: true; seq: number }> {
    const run = await this.store.findRunById(runId);
    if (!run) {
      throw new AiChatNotFoundError(`AI chat run '${runId}' was not found.`);
    }

    // Idempotency guard: ignore duplicate callbacks once the run is terminal.
    if (run.status === 'COMPLETED' || run.status === 'FAILED') {
      const lastSeq =
        run.events.length > 0 ? run.events[run.events.length - 1].seq : 0;
      return { accepted: true, seq: lastSeq };
    }

    const updatedAt = this.now();

    if (incoming.event === 'answer.final') {
      const answer =
        typeof incoming.payload.answer === 'string'
          ? incoming.payload.answer
          : '';
      const detectedIntent =
        typeof incoming.payload.detected_intent === 'string'
          ? incoming.payload.detected_intent
          : null;
      const persisted = await this.unitOfWork.run(async (context) => {
        // Atomic CAS guard: only the first terminal callback persists event + audit fact.
        const updated = await this.store.updateRunStatus(
          run.runId,
          {
            status: 'COMPLETED',
            answer,
            detectedIntent,
            responsePayload: incoming.payload,
            updatedAt,
            onlyIfNonTerminal: true,
          },
          context,
        );
        if (!updated) {
          return null;
        }
        const ev = await this.store.appendRunEvent(
          run.sessionId,
          run.runId,
          {
            event: incoming.event,
            summary: incoming.summary,
            payload: incoming.payload,
            timestamp: incoming.timestamp,
          },
          updatedAt,
          context,
        );
        await this.outbox.append(
          {
            event_id: this.generateId(),
            event_type: AUDIT_FACT_EVENT_TYPE,
            event_version: AUDIT_FACT_EVENT_VERSION_V2,
            producer: 'incidents',
            occurred_at: updatedAt.toISOString(),
            resource: {
              type: 'incidents.ai_chat_run',
              id: run.runId,
              sequence: 2,
            },
            payload: {
              actor: { type: 'service', id: 'sre-agent' },
              action: 'incidents.ai_chat.completed',
              changes: [
                { field: 'status', before: run.status, after: 'COMPLETED' },
                {
                  field: 'detected_intent',
                  before: null,
                  after: detectedIntent,
                },
              ],
            },
            context: {},
          },
          context,
        );
        return ev;
      });
      if (!persisted) {
        const latest = await this.store.findRunById(runId);
        const lastSeq =
          latest && latest.events.length > 0
            ? latest.events[latest.events.length - 1].seq
            : 0;
        return { accepted: true, seq: lastSeq };
      }
      this.emitToSession(run.sessionId, persisted);
      return { accepted: true, seq: persisted.seq };
    }

    if (incoming.event === 'run.failed') {
      const errMsg =
        typeof incoming.payload.error === 'string'
          ? incoming.payload.error
          : incoming.summary || 'AI chat run failed';
      const persisted = await this.unitOfWork.run(async (context) => {
        const updated = await this.store.updateRunStatus(
          run.runId,
          {
            status: 'FAILED',
            error: errMsg,
            updatedAt,
            onlyIfNonTerminal: true,
          },
          context,
        );
        if (!updated) {
          return null;
        }
        const ev = await this.store.appendRunEvent(
          run.sessionId,
          run.runId,
          {
            event: incoming.event,
            summary: incoming.summary,
            payload: incoming.payload,
            timestamp: incoming.timestamp,
          },
          updatedAt,
          context,
        );
        await this.outbox.append(
          {
            event_id: this.generateId(),
            event_type: AUDIT_FACT_EVENT_TYPE,
            event_version: AUDIT_FACT_EVENT_VERSION_V2,
            producer: 'incidents',
            occurred_at: updatedAt.toISOString(),
            resource: {
              type: 'incidents.ai_chat_run',
              id: run.runId,
              sequence: 2,
            },
            payload: {
              actor: { type: 'service', id: 'sre-agent' },
              action: 'incidents.ai_chat.failed',
              changes: [
                { field: 'status', before: run.status, after: 'FAILED' },
                { field: 'error', before: null, after: errMsg.slice(0, 500) },
              ],
            },
            context: {},
          },
          context,
        );
        return ev;
      });
      if (!persisted) {
        const latest = await this.store.findRunById(runId);
        const lastSeq =
          latest && latest.events.length > 0
            ? latest.events[latest.events.length - 1].seq
            : 0;
        return { accepted: true, seq: lastSeq };
      }
      this.emitToSession(run.sessionId, persisted);
      return { accepted: true, seq: persisted.seq };
    }

    const persisted = await this.store.appendRunEvent(
      run.sessionId,
      run.runId,
      {
        event: incoming.event,
        summary: incoming.summary,
        payload: incoming.payload,
        timestamp: incoming.timestamp,
      },
      updatedAt,
    );

    if (
      run.status === 'QUEUED' &&
      (incoming.event === 'run_start' || incoming.event === 'turn_start')
    ) {
      await this.store.updateRunStatus(run.runId, {
        status: 'RUNNING',
        updatedAt,
        onlyIfNonTerminal: true,
      });
    }

    this.emitToSession(run.sessionId, persisted);
    return { accepted: true, seq: persisted.seq };
  }

  async streamSession(
    sessionId: string,
    ownerId: string,
    lastEventId?: string,
  ): Promise<Observable<MessageEvent>> {
    const session = await this.store.findSessionById(sessionId);
    if (!session) {
      throw new AiChatNotFoundError(
        `AI chat session '${sessionId}' was not found.`,
      );
    }
    if (session.ownerId !== ownerId) {
      throw new AiChatForbiddenError();
    }

    const parsedSeq = parseLastEventSeq(lastEventId);
    const MAX_SSE_BUFFER = 500;

    return new Observable<MessageEvent>((subscriber) => {
      const subject = this.getOrCreateSubject(sessionId);
      let highestSeenSeq = parsedSeq ?? 0;
      let replaying = true;
      let buffered: AiChatRunEventRecord[] = [];
      let closed = false;

      // Subscribe to live events BEFORE replay starts to eliminate the replay->live gap.
      const liveSub = subject.subscribe({
        next: (event) => {
          if (closed) {
            return;
          }
          if (replaying) {
            if (buffered.length >= MAX_SSE_BUFFER) {
              buffered.shift();
              this.logger.warn(
                `SSE replay buffer exceeded ${MAX_SSE_BUFFER} events for session ${sessionId}; dropping oldest`,
              );
            }
            buffered.push(event);
            return;
          }
          if (event.seq > highestSeenSeq) {
            highestSeenSeq = event.seq;
            subscriber.next(toSseMessage(event));
          }
        },
        error: (err: unknown) => subscriber.error(err),
      });

      const heartbeatSub = interval(25_000).subscribe(() => {
        if (!closed) {
          subscriber.next({
            type: 'heartbeat',
            data: { timestamp: this.now().toISOString() },
          });
        }
      });

      void this.store
        .listSessionEventsAfter(sessionId, parsedSeq ?? 0, 200)
        .then((replayed) => {
          if (closed) {
            return;
          }
          for (const event of replayed) {
            if (closed) {
              return;
            }
            if (event.seq > highestSeenSeq) {
              highestSeenSeq = event.seq;
              subscriber.next(toSseMessage(event));
            }
          }
          buffered.sort((a, b) => a.seq - b.seq);
          for (const event of buffered) {
            if (closed) {
              return;
            }
            if (event.seq > highestSeenSeq) {
              highestSeenSeq = event.seq;
              subscriber.next(toSseMessage(event));
            }
          }
          buffered = [];
          replaying = false;
        })
        .catch((err: unknown) => {
          if (!closed) {
            subscriber.error(err);
          }
        });

      return () => {
        closed = true;
        liveSub.unsubscribe();
        heartbeatSub.unsubscribe();
        const current = this.sessionStreams.get(sessionId);
        if (current && !current.observed) {
          this.sessionStreams.delete(sessionId);
        }
      };
    });
  }

  async getRun(runId: string, ownerId: string): Promise<AiChatRunRecord> {
    const run = await this.store.findRunById(runId);
    if (!run) {
      throw new AiChatNotFoundError(`AI chat run '${runId}' was not found.`);
    }
    if (run.ownerId !== ownerId) {
      throw new AiChatForbiddenError();
    }
    return run;
  }

  listSessions(
    ownerId: string,
    limit = 50,
  ): Promise<readonly AiChatSessionRecord[]> {
    return this.store.listSessionsByOwner(ownerId, limit);
  }

  private getOrCreateSubject(sessionId: string): Subject<AiChatRunEventRecord> {
    let subject = this.sessionStreams.get(sessionId);
    if (!subject) {
      subject = new Subject<AiChatRunEventRecord>();
      this.sessionStreams.set(sessionId, subject);
    }
    return subject;
  }

  private emitToSession(sessionId: string, event: AiChatRunEventRecord): void {
    const subject = this.sessionStreams.get(sessionId);
    if (subject) {
      subject.next(event);
    }
  }

  private async dispatchToSreAgent(
    run: AiChatRunRecord,
    cmd: SubmitAiChatCommand,
    history: readonly { role: 'user' | 'assistant'; content: string }[],
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const baseUrl = this.config?.get<string>('SRE_AGENT_BASE_URL')?.trim();
    const token = this.config?.get<string>('SRE_AGENT_DISPATCH_TOKEN')?.trim();
    if (!baseUrl || !token) {
      return {
        ok: false,
        error:
          'SRE_AGENT_BASE_URL and SRE_AGENT_DISPATCH_TOKEN must be configured',
      };
    }

    const callbackBase = this.config
      ?.get<string>('CORE_CALLBACK_BASE_URL')
      ?.trim();
    const eventCallbackUrl = callbackBase
      ? `${callbackBase.replace(/\/+$/, '')}/api/v1/ai/runs/${run.runId}/events`
      : null;

    const url = `${baseUrl.replace(/\/+$/, '')}/v1/chat`;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          run_id: run.runId,
          session_id: run.sessionId,
          message: cmd.message,
          history,
          actor_id: cmd.ownerId,
          actor_role: cmd.ownerRole,
          allowed_permissions: cmd.allowedPermissions,
          context_hints: cmd.contextHints ?? {},
          ...(eventCallbackUrl ? { event_callback_url: eventCallbackUrl } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      });

      if (response.status === 200 || response.status === 202) {
        return { ok: true };
      }

      const detail = await response.text().catch(() => '');
      return {
        ok: false,
        error: `sre-agent returned ${response.status}: ${detail.slice(0, 300)}`,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to dispatch AI chat run ${run.runId}: ${message}`,
      );
      return { ok: false, error: message };
    }
  }
}

function deriveSessionTitle(message: string): string {
  const normalized = message.replace(/\s+/g, ' ').trim();
  if (normalized.length <= 80) {
    return normalized || 'New Chat';
  }
  return `${normalized.slice(0, 77)}...`;
}

function parseLastEventSeq(raw?: string): number | null {
  if (!raw || raw.trim().length === 0) {
    return null;
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }
  return parsed;
}

function toSseMessage(event: AiChatRunEventRecord): MessageEvent {
  return {
    id: String(event.seq),
    type: event.event,
    data: {
      seq: event.seq,
      run_id: event.runId,
      session_id: event.sessionId,
      summary: event.summary,
      payload: event.payload,
      timestamp: event.timestamp,
    },
  };
}

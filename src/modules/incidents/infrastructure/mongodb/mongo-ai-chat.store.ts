import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession } from 'mongoose';
import type { UnitOfWorkContext } from '@platform/events';
import type {
  AiChatRunEventRecord,
  AiChatRunRecord,
  AiChatRunStatus,
  AiChatRunStatusPatch,
  AiChatSessionRecord,
  AiChatStorePort,
} from '../../application/ai-chat-store.port';
import {
  AI_CHAT_RUN_MODEL,
  AI_CHAT_SESSION_MODEL,
  type AiChatRunEntry,
  type AiChatSessionEntry,
} from './ai-chat.schema';

interface LeanExec<TResult> {
  exec(): Promise<TResult>;
}

interface MongoQuery<TResult> {
  session(session: ClientSession): MongoQuery<TResult>;
  sort(fields: Record<string, 1 | -1>): MongoQuery<TResult>;
  limit(n: number): MongoQuery<TResult>;
  lean(): LeanExec<TResult>;
  exec(): Promise<TResult>;
}

interface SessionModel {
  find(filter: Record<string, unknown>): MongoQuery<AiChatSessionEntry[]>;
  findOne(
    filter: Record<string, unknown>,
  ): MongoQuery<AiChatSessionEntry | null>;
  create(
    docs: readonly AiChatSessionEntry[],
    options?: { readonly session?: ClientSession },
  ): Promise<AiChatSessionEntry[]>;
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: {
      readonly returnDocument?: 'after' | 'before';
      readonly session?: ClientSession;
    },
  ): MongoQuery<AiChatSessionEntry | null>;
}

interface RunModel {
  find(filter: Record<string, unknown>): MongoQuery<AiChatRunEntry[]>;
  findOne(filter: Record<string, unknown>): MongoQuery<AiChatRunEntry | null>;
  create(
    docs: readonly AiChatRunEntry[],
    options?: { readonly session?: ClientSession },
  ): Promise<AiChatRunEntry[]>;
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: {
      readonly returnDocument?: 'after' | 'before';
      readonly session?: ClientSession;
    },
  ): MongoQuery<AiChatRunEntry | null>;
}

@Injectable()
export class MongoAiChatStore implements AiChatStorePort {
  constructor(
    @InjectModel(AI_CHAT_SESSION_MODEL)
    private readonly sessions: SessionModel,
    @InjectModel(AI_CHAT_RUN_MODEL)
    private readonly runs: RunModel,
  ) {}

  async createSession(
    session: AiChatSessionRecord,
    uow?: UnitOfWorkContext,
  ): Promise<AiChatSessionRecord> {
    const dbSession = getMongoSession(uow);
    await this.sessions.create([toSessionEntry(session)], {
      ...(dbSession ? { session: dbSession } : {}),
    });
    return session;
  }

  async findSessionById(
    sessionId: string,
    uow?: UnitOfWorkContext,
  ): Promise<AiChatSessionRecord | null> {
    const query = this.sessions.findOne({ sessionId });
    const dbSession = getMongoSession(uow);
    if (dbSession) {
      query.session(dbSession);
    }
    const doc = await query.lean().exec();
    return doc ? toSessionRecord(doc) : null;
  }

  async listSessionsByOwner(
    ownerId: string,
    limit: number,
  ): Promise<readonly AiChatSessionRecord[]> {
    const docs = await this.sessions
      .find({ ownerId })
      .sort({ updatedAt: -1 })
      .limit(limit)
      .lean()
      .exec();
    return docs.map(toSessionRecord);
  }

  async touchSession(
    sessionId: string,
    lastRunId: string,
    updatedAt: Date,
    uow?: UnitOfWorkContext,
  ): Promise<void> {
    const dbSession = getMongoSession(uow);
    await this.sessions
      .findOneAndUpdate(
        { sessionId },
        { $set: { lastRunId, updatedAt } },
        {
          returnDocument: 'after',
          ...(dbSession ? { session: dbSession } : {}),
        },
      )
      .lean()
      .exec();
  }

  async createRun(
    run: AiChatRunRecord,
    uow?: UnitOfWorkContext,
  ): Promise<AiChatRunRecord> {
    const dbSession = getMongoSession(uow);
    await this.runs.create([toRunEntry(run)], {
      ...(dbSession ? { session: dbSession } : {}),
    });
    return run;
  }

  async findRunById(
    runId: string,
    uow?: UnitOfWorkContext,
  ): Promise<AiChatRunRecord | null> {
    const query = this.runs.findOne({ runId });
    const dbSession = getMongoSession(uow);
    if (dbSession) {
      query.session(dbSession);
    }
    const doc = await query.lean().exec();
    return doc ? toRunRecord(doc) : null;
  }

  async listRecentCompletedRuns(
    sessionId: string,
    limit: number,
  ): Promise<readonly AiChatRunRecord[]> {
    const docs = await this.runs
      .find({ sessionId, status: 'COMPLETED' })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()
      .exec();
    return docs.reverse().map(toRunRecord);
  }

  async listSessionEventsAfter(
    sessionId: string,
    afterSeq: number,
    limit: number,
  ): Promise<readonly AiChatRunEventRecord[]> {
    const docs = await this.runs
      .find({ sessionId })
      .sort({ createdAt: 1 })
      .limit(100)
      .lean()
      .exec();
    const collected: AiChatRunEventRecord[] = [];
    for (const doc of docs) {
      for (const raw of doc.events ?? []) {
        const event = toEventRecord(raw, doc.runId, doc.sessionId);
        if (event.seq > afterSeq) {
          collected.push(event);
        }
      }
    }
    collected.sort((a, b) => a.seq - b.seq);
    return collected.slice(0, limit);
  }

  async appendRunEvent(
    sessionId: string,
    runId: string,
    event: Omit<AiChatRunEventRecord, 'seq' | 'runId' | 'sessionId'>,
    updatedAt: Date,
    uow?: UnitOfWorkContext,
  ): Promise<AiChatRunEventRecord> {
    const dbSession = getMongoSession(uow);
    const updatedSession = await this.sessions
      .findOneAndUpdate(
        { sessionId },
        { $inc: { nextEventSeq: 1 }, $set: { updatedAt } },
        {
          returnDocument: 'after',
          ...(dbSession ? { session: dbSession } : {}),
        },
      )
      .lean()
      .exec();

    const seq = updatedSession?.nextEventSeq ?? 1;
    const record: AiChatRunEventRecord = {
      seq,
      runId,
      sessionId,
      event: event.event,
      summary: event.summary,
      payload: event.payload,
      timestamp: event.timestamp,
    };

    await this.runs
      .findOneAndUpdate(
        { runId },
        { $push: { events: { ...record } }, $set: { updatedAt } },
        {
          returnDocument: 'after',
          ...(dbSession ? { session: dbSession } : {}),
        },
      )
      .lean()
      .exec();

    return record;
  }

  async updateRunStatus(
    runId: string,
    patch: AiChatRunStatusPatch,
    uow?: UnitOfWorkContext,
  ): Promise<AiChatRunRecord | null> {
    const dbSession = getMongoSession(uow);
    const filter: Record<string, unknown> = patch.onlyIfNonTerminal
      ? { runId, status: { $nin: ['COMPLETED', 'FAILED'] } }
      : { runId };
    const setFields: Record<string, unknown> = {
      status: patch.status,
      updatedAt: patch.updatedAt,
    };
    if (patch.answer !== undefined) setFields.answer = patch.answer;
    if (patch.detectedIntent !== undefined) {
      setFields.detectedIntent = patch.detectedIntent;
    }
    if (patch.responsePayload !== undefined) {
      setFields.responsePayload = patch.responsePayload;
    }
    if (patch.error !== undefined) setFields.error = patch.error;

    const updated = await this.runs
      .findOneAndUpdate(
        filter,
        { $set: setFields },
        {
          returnDocument: 'after',
          ...(dbSession ? { session: dbSession } : {}),
        },
      )
      .lean()
      .exec();

    return updated ? toRunRecord(updated) : null;
  }
}

function getMongoSession(uow?: UnitOfWorkContext): ClientSession | undefined {
  if (!uow || typeof uow !== 'object') {
    return undefined;
  }
  const candidate = (uow as { readonly session?: unknown }).session;
  return candidate ? (candidate as ClientSession) : undefined;
}

function toSessionEntry(record: AiChatSessionRecord): AiChatSessionEntry {
  return {
    sessionId: record.sessionId,
    ownerId: record.ownerId,
    title: record.title,
    lastRunId: record.lastRunId,
    nextEventSeq: record.nextEventSeq,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function toSessionRecord(entry: AiChatSessionEntry): AiChatSessionRecord {
  return {
    sessionId: entry.sessionId,
    ownerId: entry.ownerId,
    title: entry.title,
    lastRunId: entry.lastRunId ?? null,
    nextEventSeq: entry.nextEventSeq ?? 0,
    createdAt: new Date(entry.createdAt),
    updatedAt: new Date(entry.updatedAt),
  };
}

function toRunEntry(record: AiChatRunRecord): AiChatRunEntry {
  return {
    runId: record.runId,
    sessionId: record.sessionId,
    ownerId: record.ownerId,
    status: record.status,
    message: record.message,
    answer: record.answer,
    detectedIntent: record.detectedIntent,
    responsePayload: record.responsePayload,
    error: record.error,
    events: record.events.map((e) => ({ ...e })),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function toRunRecord(entry: AiChatRunEntry): AiChatRunRecord {
  return {
    runId: entry.runId,
    sessionId: entry.sessionId,
    ownerId: entry.ownerId,
    status: entry.status as AiChatRunStatus,
    message: entry.message,
    answer: entry.answer ?? null,
    detectedIntent: entry.detectedIntent ?? null,
    responsePayload: entry.responsePayload ?? null,
    error: entry.error ?? null,
    events: (entry.events ?? []).map((raw) =>
      toEventRecord(raw, entry.runId, entry.sessionId),
    ),
    createdAt: new Date(entry.createdAt),
    updatedAt: new Date(entry.updatedAt),
  };
}

function toEventRecord(
  raw: Record<string, unknown>,
  fallbackRunId: string,
  fallbackSessionId: string,
): AiChatRunEventRecord {
  return {
    seq: typeof raw.seq === 'number' ? raw.seq : 0,
    runId: typeof raw.runId === 'string' ? raw.runId : fallbackRunId,
    sessionId:
      typeof raw.sessionId === 'string' ? raw.sessionId : fallbackSessionId,
    event: typeof raw.event === 'string' ? raw.event : 'message',
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    payload:
      raw.payload && typeof raw.payload === 'object'
        ? (raw.payload as Record<string, unknown>)
        : {},
    timestamp:
      typeof raw.timestamp === 'string'
        ? raw.timestamp
        : new Date().toISOString(),
  };
}

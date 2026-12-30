import type { UnitOfWorkContext } from '@platform/events';

export const AI_CHAT_STORE = Symbol('AI_CHAT_STORE');

export type AiChatRunStatus = 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';

export interface AiChatRunEventRecord {
  readonly seq: number;
  readonly runId: string;
  readonly sessionId: string;
  readonly event: string;
  readonly summary: string;
  readonly payload: Record<string, unknown>;
  readonly timestamp: string;
}

export interface AiChatSessionRecord {
  readonly sessionId: string;
  readonly ownerId: string;
  readonly title: string;
  readonly lastRunId: string | null;
  readonly nextEventSeq: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface AiChatRunRecord {
  readonly runId: string;
  readonly sessionId: string;
  readonly ownerId: string;
  readonly status: AiChatRunStatus;
  readonly message: string;
  readonly answer: string | null;
  readonly detectedIntent: string | null;
  readonly responsePayload: Record<string, unknown> | null;
  readonly error: string | null;
  readonly events: readonly AiChatRunEventRecord[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface AiChatRunStatusPatch {
  readonly status: AiChatRunStatus;
  readonly answer?: string | null;
  readonly detectedIntent?: string | null;
  readonly responsePayload?: Record<string, unknown> | null;
  readonly error?: string | null;
  readonly updatedAt: Date;
  readonly onlyIfNonTerminal?: boolean;
}

export interface AiChatStorePort {
  createSession(
    session: AiChatSessionRecord,
    uow?: UnitOfWorkContext,
  ): Promise<AiChatSessionRecord>;
  findSessionById(
    sessionId: string,
    uow?: UnitOfWorkContext,
  ): Promise<AiChatSessionRecord | null>;
  listSessionsByOwner(
    ownerId: string,
    limit: number,
  ): Promise<readonly AiChatSessionRecord[]>;
  touchSession(
    sessionId: string,
    lastRunId: string,
    updatedAt: Date,
    uow?: UnitOfWorkContext,
  ): Promise<void>;

  createRun(
    run: AiChatRunRecord,
    uow?: UnitOfWorkContext,
  ): Promise<AiChatRunRecord>;
  findRunById(
    runId: string,
    uow?: UnitOfWorkContext,
  ): Promise<AiChatRunRecord | null>;
  listRecentCompletedRuns(
    sessionId: string,
    limit: number,
  ): Promise<readonly AiChatRunRecord[]>;
  listSessionEventsAfter(
    sessionId: string,
    afterSeq: number,
    limit: number,
  ): Promise<readonly AiChatRunEventRecord[]>;
  appendRunEvent(
    sessionId: string,
    runId: string,
    event: Omit<AiChatRunEventRecord, 'seq' | 'runId' | 'sessionId'>,
    updatedAt: Date,
    uow?: UnitOfWorkContext,
  ): Promise<AiChatRunEventRecord>;
  updateRunStatus(
    runId: string,
    patch: AiChatRunStatusPatch,
    uow?: UnitOfWorkContext,
  ): Promise<AiChatRunRecord | null>;
}

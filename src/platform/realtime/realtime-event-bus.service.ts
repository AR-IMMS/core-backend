import {
  Injectable,
  Logger,
  Optional,
  type MessageEvent,
} from '@nestjs/common';
import {
  NatsJetStreamService,
  PLATFORM_REALTIME_STREAM,
  REALTIME_SUBJECT_PREFIX,
} from '@platform/nats';
import {
  concat,
  filter,
  from,
  map,
  merge,
  Observable,
  Subject,
  timer,
} from 'rxjs';
import type {
  PlatformRealtimePublisherPort,
  RealtimeEventEnvelope,
  RealtimeTopic,
} from './realtime.contracts';

interface BufferedEvent {
  readonly seq: number;
  readonly envelope: RealtimeEventEnvelope;
}

const MAX_MEMORY_BUFFER = 500;
const HEARTBEAT_INTERVAL_MS = 25_000;

/**
 * Unified multi-replica realtime event bus backed by NATS JetStream
 * (`PLATFORM_REALTIME`). Falls back cleanly to a bounded in-memory ring buffer
 * when `NATS_URL` is unset (e.g., unit tests / standalone dev).
 */
@Injectable()
export class RealtimeEventBusService implements PlatformRealtimePublisherPort {
  private readonly logger = new Logger(RealtimeEventBusService.name);
  private readonly live$ = new Subject<BufferedEvent>();
  private readonly memoryBuffer: BufferedEvent[] = [];
  private localSeq = 0;

  constructor(@Optional() private readonly nats?: NatsJetStreamService) {}

  async publish<T = Record<string, unknown>>(
    event: RealtimeEventEnvelope<T>,
  ): Promise<void> {
    const normalized = event as RealtimeEventEnvelope;
    if (this.nats?.isEnabled()) {
      const subject = `${REALTIME_SUBJECT_PREFIX}${normalized.topic}`;
      await this.nats.publishRealtimeEvent(
        subject,
        normalized,
        normalized.event_id,
      );
      return;
    }
    this.localSeq += 1;
    const entry: BufferedEvent = { seq: this.localSeq, envelope: normalized };
    this.memoryBuffer.push(entry);
    if (this.memoryBuffer.length > MAX_MEMORY_BUFFER) {
      this.memoryBuffer.shift();
    }
    this.live$.next(entry);
  }

  stream(options: {
    readonly topics: readonly RealtimeTopic[];
    readonly lastEventId?: string;
    readonly onConnect?: () => void;
    readonly onDisconnect?: () => void;
  }): Observable<MessageEvent> {
    const uniqueTopics = [...new Set(options.topics)];
    const parsedSeq = parseLastEventSeq(options.lastEventId);
    const heartbeat$ = timer(0, HEARTBEAT_INTERVAL_MS).pipe(
      map((): MessageEvent => ({
        type: 'heartbeat',
        data: { timestamp: new Date().toISOString() },
      })),
    );

    if (this.nats?.isEnabled()) {
      return this.streamFromNats(
        uniqueTopics,
        parsedSeq,
        heartbeat$,
        options.onConnect,
        options.onDisconnect,
      );
    }

    const topicSet = new Set<RealtimeTopic>(uniqueTopics);
    let highestSeenSeq = parsedSeq ?? 0;

    const earliestBufferedSeq =
      this.memoryBuffer.length > 0 ? this.memoryBuffer[0].seq : null;
    const isCursorEvicted =
      parsedSeq !== null &&
      ((earliestBufferedSeq !== null && parsedSeq < earliestBufferedSeq - 1) ||
        parsedSeq > this.localSeq);

    const resyncEvents: MessageEvent[] = isCursorEvicted
      ? [
          {
            type: 'system.resync_required',
            data: {
              topics: uniqueTopics,
              reason: 'cursor_evicted',
              requested_seq: parsedSeq,
              timestamp: new Date().toISOString(),
            },
          },
        ]
      : [];

    const replayEvents =
      parsedSeq !== null && !isCursorEvicted
        ? this.memoryBuffer.filter(
            (entry) =>
              entry.seq > parsedSeq && topicSet.has(entry.envelope.topic),
          )
        : [];

    const replay$ = from([
      ...resyncEvents,
      ...replayEvents.map((entry) => {
        if (entry.seq > highestSeenSeq) {
          highestSeenSeq = entry.seq;
        }
        return toSseMessage(entry.seq, entry.envelope);
      }),
    ]);

    const incoming$ = this.live$.pipe(
      filter(
        (entry) =>
          (isCursorEvicted || entry.seq > highestSeenSeq) &&
          topicSet.has(entry.envelope.topic),
      ),
      map((entry) => {
        if (entry.seq > highestSeenSeq) {
          highestSeenSeq = entry.seq;
        }
        return toSseMessage(entry.seq, entry.envelope);
      }),
    );

    return new Observable<MessageEvent>((subscriber) => {
      options.onConnect?.();
      const sub = concat(replay$, merge(incoming$, heartbeat$)).subscribe(
        subscriber,
      );
      return () => {
        sub.unsubscribe();
        options.onDisconnect?.();
      };
    });
  }

  private streamFromNats(
    topics: readonly RealtimeTopic[],
    parsedSeq: number | null,
    heartbeat$: Observable<MessageEvent>,
    onConnect?: () => void,
    onDisconnect?: () => void,
  ): Observable<MessageEvent> {
    const filterSubjects = topics.map(
      (topic) => `${REALTIME_SUBJECT_PREFIX}${topic}`,
    );
    const natsEvents$ = new Observable<MessageEvent>((subscriber) => {
      let closed = false;
      let closeMessages: (() => Promise<void>) | null = null;
      const nats = this.nats!;

      void (async () => {
        try {
          const messages = await nats.subscribeOrdered({
            stream: PLATFORM_REALTIME_STREAM,
            filterSubjects,
            startSeq: parsedSeq !== null ? parsedSeq + 1 : undefined,
          });
          if (closed) {
            await messages.close();
            return;
          }
          closeMessages = () => messages.close().then(() => undefined);
          for await (const msg of messages) {
            if (closed) break;
            try {
              const envelope = JSON.parse(
                Buffer.from(msg.data).toString('utf8'),
              ) as RealtimeEventEnvelope;
              subscriber.next(toSseMessage(msg.seq, envelope));
            } catch (error) {
              this.logger.warn(
                `Skipping malformed realtime event on ${msg.subject}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        } catch (error) {
          if (!closed) {
            this.logger.warn(
              `NATS realtime SSE stream error: ${error instanceof Error ? error.message : String(error)}`,
            );
            subscriber.error(error);
          }
        }
      })();

      return () => {
        closed = true;
        if (closeMessages) {
          void closeMessages().catch(() => undefined);
        }
      };
    });

    return new Observable<MessageEvent>((subscriber) => {
      onConnect?.();
      const sub = merge(natsEvents$, heartbeat$).subscribe(subscriber);
      return () => {
        sub.unsubscribe();
        onDisconnect?.();
      };
    });
  }
}

function toSseMessage(
  seq: number,
  envelope: RealtimeEventEnvelope,
): MessageEvent {
  return {
    id: String(seq),
    type: envelope.type,
    data: envelope,
  };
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

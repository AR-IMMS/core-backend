import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type MessageEvent,
} from '@nestjs/common';
import {
  REALTIME_EVENT_PUBLISHER_PORT,
  type PlatformRealtimePublisherPort,
} from '@platform/realtime';
import {
  concat,
  filter,
  from,
  interval,
  map,
  merge,
  Observable,
  Subject,
} from 'rxjs';
import { INCIDENT_STORE } from './incident-store.token';
import type { IncidentStorePort } from './incident-store.port';
import type { IncidentEventRecord } from '../domain/incident';

@Injectable()
export class IncidentEventBusService {
  private readonly logger = new Logger(IncidentEventBusService.name);
  private readonly live$ = new Subject<IncidentEventRecord>();

  constructor(
    @Inject(INCIDENT_STORE) private readonly store: IncidentStorePort,
    @Optional()
    @Inject(REALTIME_EVENT_PUBLISHER_PORT)
    private readonly realtime?: PlatformRealtimePublisherPort,
  ) {}

  publish(event: IncidentEventRecord): void {
    this.live$.next(event);
    if (this.realtime) {
      void this.realtime
        .publish({
          event_id: event.eventId,
          topic: 'incidents',
          type: event.type,
          occurred_at: event.occurredAt.toISOString(),
          entity_id: event.incidentId,
          payload: {
            incident_id: event.incidentId,
            seq: event.seq,
            ...event.payload,
          },
        })
        .catch((error: unknown) => {
          this.logger.warn(
            `Failed to publish incident event ${event.eventId} to unified realtime bus: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
    }
  }

  stream(lastEventId?: string): Observable<MessageEvent> {
    const parsedSeq = parseLastEventSeq(lastEventId);
    let highestSeenSeq = parsedSeq ?? 0;

    const replay$ =
      parsedSeq !== null
        ? from(this.store.listEventsAfter(parsedSeq, 200)).pipe(
            concatMapEvents((event) => {
              if (event.seq > highestSeenSeq) {
                highestSeenSeq = event.seq;
              }
              return toSseMessage(event);
            }),
          )
        : from([] as MessageEvent[]);

    const incoming$ = this.live$.pipe(
      filter((event) => event.seq > highestSeenSeq),
      map((event) => {
        highestSeenSeq = event.seq;
        return toSseMessage(event);
      }),
    );

    const heartbeat$ = interval(25_000).pipe(
      map((): MessageEvent => ({
        type: 'heartbeat',
        data: { timestamp: new Date().toISOString() },
      })),
    );

    return concat(replay$, merge(incoming$, heartbeat$));
  }
}

function concatMapEvents(mapper: (event: IncidentEventRecord) => MessageEvent) {
  return (
    source: Observable<readonly IncidentEventRecord[]>,
  ): Observable<MessageEvent> =>
    new Observable<MessageEvent>((subscriber) => {
      const sub = source.subscribe({
        next: (events) => {
          for (const event of events) {
            subscriber.next(mapper(event));
          }
        },
        error: (err: unknown) => subscriber.error(err),
        complete: () => subscriber.complete(),
      });
      return () => sub.unsubscribe();
    });
}

function toSseMessage(event: IncidentEventRecord): MessageEvent {
  return {
    id: String(event.seq),
    type: event.type,
    data: {
      event_id: event.eventId,
      incident_id: event.incidentId,
      occurred_at: event.occurredAt.toISOString(),
      ...event.payload,
    },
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

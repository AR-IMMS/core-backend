import {
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AckPolicy,
  DeliverPolicy,
  DiscardPolicy,
  NatsError,
  RetentionPolicy,
  StorageType,
  StringCodec,
  connect,
  nanos,
  type ConsumerMessages,
  type JetStreamClient,
  type JetStreamManager,
  type NatsConnection,
} from 'nats';
import {
  FLEET_EVENTS_DUPLICATE_WINDOW_MS,
  FLEET_EVENTS_MAX_AGE_MS,
  FLEET_EVENTS_MAX_BYTES,
  FLEET_EVENTS_STREAM,
  FLEET_EVENTS_SUBJECTS,
  INCIDENT_EVENTS_STREAM,
  INCIDENT_EVENTS_SUBJECTS,
  PLATFORM_REALTIME_STREAM,
  REALTIME_MAX_AGE_MS,
  REALTIME_MAX_BYTES,
  REALTIME_SUBJECTS,
} from './nats.constants';

export interface DurableConsumerOptions {
  readonly stream: string;
  readonly durableName: string;
  readonly filterSubject: string;
  readonly ackWaitMs?: number;
  readonly maxDeliver?: number;
}

export interface OrderedConsumerSubscribeOptions {
  readonly stream: string;
  readonly filterSubjects: readonly string[];
  readonly startSeq?: number;
}

/**
 * Manages the shared NATS connection and JetStream client for async Fleet events.
 * Operates as a no-op when NATS_URL is unset so unit/isolated tests need no broker.
 */
@Injectable()
export class NatsJetStreamService implements OnModuleInit, OnModuleDestroy {
  private nc: NatsConnection | null = null;
  private js: JetStreamClient | null = null;
  private jsm: JetStreamManager | null = null;
  private readonly codec = StringCodec();
  private readonly logger = new Logger(NatsJetStreamService.name);

  constructor(@Optional() private readonly config?: ConfigService) {}

  get url(): string | undefined {
    return typeof this.config?.get === 'function'
      ? this.config.get<string>('NATS_URL')
      : undefined;
  }

  isEnabled(): boolean {
    return Boolean(this.url);
  }

  async onModuleInit(): Promise<void> {
    const serverUrl = this.url;
    if (!serverUrl) {
      return;
    }
    this.nc = await connect({
      servers: serverUrl,
      name: 'core-backend',
      maxReconnectAttempts: -1,
      reconnectTimeWait: 1_000,
    });
    this.js = this.nc.jetstream();
    this.jsm = await this.nc.jetstreamManager();
    await this.ensureFleetEventsStream();
    await this.ensureIncidentEventsStream();
    await this.ensureRealtimeStream();
  }

  /** Idempotently creates or updates the PLATFORM_REALTIME LimitsPolicy stream. */
  async ensureRealtimeStream(): Promise<void> {
    if (!this.jsm) {
      throw new Error('NATS JetStream manager is not initialized');
    }
    const streamConfig = {
      name: PLATFORM_REALTIME_STREAM,
      subjects: [...REALTIME_SUBJECTS],
      retention: RetentionPolicy.Limits,
      storage: StorageType.File,
      discard: DiscardPolicy.Old,
      max_age: nanos(REALTIME_MAX_AGE_MS),
      max_bytes: REALTIME_MAX_BYTES,
      num_replicas: 1,
      duplicate_window: nanos(FLEET_EVENTS_DUPLICATE_WINDOW_MS),
    };
    try {
      await this.jsm.streams.info(PLATFORM_REALTIME_STREAM);
      await this.jsm.streams.update(PLATFORM_REALTIME_STREAM, streamConfig);
    } catch (error) {
      if (!isNatsNotFoundError(error)) {
        throw error;
      }
      await this.jsm.streams.add(streamConfig);
    }
  }

  /** Idempotently creates or updates the INCIDENT_EVENTS LimitsPolicy stream. */
  async ensureIncidentEventsStream(): Promise<void> {
    if (!this.jsm) {
      throw new Error('NATS JetStream manager is not initialized');
    }
    const streamConfig = {
      name: INCIDENT_EVENTS_STREAM,
      subjects: [...INCIDENT_EVENTS_SUBJECTS],
      retention: RetentionPolicy.Limits,
      storage: StorageType.File,
      discard: DiscardPolicy.Old,
      max_age: nanos(FLEET_EVENTS_MAX_AGE_MS),
      max_bytes: FLEET_EVENTS_MAX_BYTES,
      num_replicas: 1,
      duplicate_window: nanos(FLEET_EVENTS_DUPLICATE_WINDOW_MS),
    };
    try {
      await this.jsm.streams.info(INCIDENT_EVENTS_STREAM);
      await this.jsm.streams.update(INCIDENT_EVENTS_STREAM, streamConfig);
    } catch (error) {
      if (!isNatsNotFoundError(error)) {
        throw error;
      }
      await this.jsm.streams.add(streamConfig);
    }
  }

  /** Idempotently creates or updates the FLEET_EVENTS LimitsPolicy stream. */
  async ensureFleetEventsStream(): Promise<void> {
    if (!this.jsm) {
      throw new Error('NATS JetStream manager is not initialized');
    }
    const streamConfig = {
      name: FLEET_EVENTS_STREAM,
      subjects: [...FLEET_EVENTS_SUBJECTS],
      retention: RetentionPolicy.Limits,
      storage: StorageType.File,
      discard: DiscardPolicy.Old,
      max_age: nanos(FLEET_EVENTS_MAX_AGE_MS),
      max_bytes: FLEET_EVENTS_MAX_BYTES,
      num_replicas: 1,
      duplicate_window: nanos(FLEET_EVENTS_DUPLICATE_WINDOW_MS),
    };
    try {
      await this.jsm.streams.info(FLEET_EVENTS_STREAM);
      await this.jsm.streams.update(FLEET_EVENTS_STREAM, streamConfig);
    } catch (error) {
      if (!isNatsNotFoundError(error)) {
        throw error;
      }
      await this.jsm.streams.add(streamConfig);
    }
  }

  /** Publishes a JSON event onto JetStream with Nats-Msg-Id deduplication. */
  async publishEvent(
    subject: string,
    payload: unknown,
    msgID: string,
  ): Promise<void> {
    if (!this.js) {
      throw new Error('NATS JetStream client is not connected');
    }
    await this.js.publish(subject, this.codec.encode(JSON.stringify(payload)), {
      msgID,
    });
  }

  /** Publishes a realtime event and returns its monotonic JetStream stream sequence. */
  async publishRealtimeEvent(
    subject: string,
    payload: unknown,
    msgID: string,
  ): Promise<number> {
    if (!this.js) {
      throw new Error('NATS JetStream client is not connected');
    }
    const ack = await this.js.publish(
      subject,
      this.codec.encode(JSON.stringify(payload)),
      { msgID },
    );
    return ack.seq;
  }

  /** Creates an ephemeral ordered pull consumer suitable for multi-replica SSE fan-out. */
  async subscribeOrdered(
    options: OrderedConsumerSubscribeOptions,
  ): Promise<ConsumerMessages> {
    if (!this.js) {
      throw new Error('NATS JetStream client is not connected');
    }
    const consumer = await this.js.consumers.get(options.stream, {
      filterSubjects: [...options.filterSubjects],
      ...(options.startSeq !== undefined && options.startSeq > 0
        ? {
            deliver_policy: DeliverPolicy.StartSequence,
            opt_start_seq: options.startSeq,
          }
        : {
            deliver_policy: DeliverPolicy.New,
          }),
    });
    return consumer.consume();
  }

  /** Ensures a durable explicit-ack pull consumer exists and begins consuming. */
  async consumeDurable(
    options: DurableConsumerOptions,
  ): Promise<ConsumerMessages> {
    if (!this.js || !this.jsm) {
      throw new Error('NATS JetStream client is not connected');
    }
    const consumerConfig = {
      durable_name: options.durableName,
      filter_subject: options.filterSubject,
      ack_policy: AckPolicy.Explicit,
      ack_wait: nanos(options.ackWaitMs ?? 30_000),
      max_deliver: options.maxDeliver ?? 10,
    };
    try {
      await this.jsm.consumers.info(options.stream, options.durableName);
      await this.jsm.consumers.update(
        options.stream,
        options.durableName,
        consumerConfig,
      );
    } catch (error) {
      if (!isNatsNotFoundError(error)) {
        throw error;
      }
      await this.jsm.consumers.add(options.stream, consumerConfig);
    }
    const consumer = await this.js.consumers.get(
      options.stream,
      options.durableName,
    );
    return consumer.consume();
  }

  /** Verifies NATS broker reachability via RTT when NATS_URL is configured. */
  async ping(signal?: AbortSignal): Promise<void> {
    if (!this.isEnabled()) {
      return;
    }
    if (!this.nc || this.nc.isClosed()) {
      throw new Error('NATS connection is not available');
    }
    if (!signal) {
      await this.nc.rtt();
      return;
    }
    if (signal.aborted) {
      throw new Error('NATS health probe aborted');
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(new Error('NATS health probe aborted'));
      signal.addEventListener('abort', onAbort, { once: true });
      this.nc!.rtt().then(
        () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
  }

  async onModuleDestroy(): Promise<void> {
    const conn = this.nc;
    this.nc = null;
    this.js = null;
    this.jsm = null;
    if (!conn || conn.isClosed()) {
      return;
    }
    try {
      await conn.drain();
    } catch (error) {
      this.logger.warn(
        `NATS drain failed, closing connection: ${error instanceof Error ? error.message : String(error)}`,
      );
      await conn.close();
    }
  }
}

function isNatsNotFoundError(error: unknown): boolean {
  if (!(error instanceof NatsError)) {
    return false;
  }
  const code = error.api_error?.code;
  const errCode = error.api_error?.err_code;
  return (
    code === 404 ||
    errCode === 10059 ||
    errCode === 10014 ||
    error.code === '404'
  );
}

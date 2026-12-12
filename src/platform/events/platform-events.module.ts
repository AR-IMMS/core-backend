import {
  type DynamicModule,
  type InjectionToken,
  type ModuleMetadata,
  type OnModuleInit,
  Global,
  Inject,
  Module,
  Optional,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';

import type {
  EventConsumerDispatchPort,
  EventConsumerPort,
} from './application/ports/event-consumer.port';
import { EventConsumerRegistry } from './application/event-consumer.registry';
import { OutboxRelayService } from './application/outbox-relay.service';
import {
  EVENT_CONSUMER_DISPATCH_PORT,
  EVENT_CONSUMER_PORTS,
  OUTBOX_DELIVERY_PORT,
  OUTBOX_WRITER_PORT,
  UNIT_OF_WORK_PORT,
} from './application/ports/event-ports.tokens';
import { MongoOutboxStore } from './infrastructure/mongodb/mongo-outbox.store';
import { MongoUnitOfWork } from './infrastructure/mongodb/mongo-unit-of-work';
import {
  OUTBOX_ENTRY_MODEL,
  OutboxEntrySchema,
} from './infrastructure/mongodb/outbox.schema';

const OPTIONAL_EVENT_CONSUMER_TOKENS = Symbol('OPTIONAL_EVENT_CONSUMER_TOKENS');

export interface PlatformEventsModuleOptions {
  /**
   * Modules that export the consumer provider tokens listed in `consumers`.
   * @default None; required when registering the module.
   * @example `[AuditModule]`
   */
  readonly imports: NonNullable<ModuleMetadata['imports']>;
  /**
   * Explicit consumer provider tokens registered with the relay.
   * @default None; required when registering the module.
   * @example `[AuditEventConsumer]`
   */
  readonly consumers: readonly InjectionToken[];
  /**
   * Optional consumer tokens from conditional feature modules resolved across
   * the application context on module initialization when present.
   */
  readonly optionalConsumers?: readonly InjectionToken[];
}

/**
 * Binds event ports to MongoDB persistence and the in-process relay.
 * Import `DatabaseModule` at the application boundary before registering this
 * module so Mongoose uses the application's shared connection.
 */
@Global()
@Module({})
export class PlatformEventsModule implements OnModuleInit {
  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly registry: EventConsumerRegistry,
    @Optional()
    @Inject(OPTIONAL_EVENT_CONSUMER_TOKENS)
    private readonly optionalConsumers: readonly InjectionToken[] = [],
  ) {}

  onModuleInit(): void {
    for (const token of this.optionalConsumers) {
      let consumer: EventConsumerPort | undefined;
      try {
        consumer = this.moduleRef.get<EventConsumerPort>(token, {
          strict: false,
        });
      } catch {
        consumer = undefined;
      }
      if (consumer) {
        this.registry.register(consumer);
      }
    }
  }

  /**
   * Creates the global event module and registers its consumer allowlist.
   * @param options Consumer modules and exported consumer provider tokens.
   * @returns Dynamic Nest module exposing event ports and the relay service.
   * @example `PlatformEventsModule.register({ imports: [AuditModule], consumers: [AuditEventConsumer] })`
   */
  static register(options: PlatformEventsModuleOptions): DynamicModule {
    return {
      module: PlatformEventsModule,
      imports: [
        ...options.imports,
        MongooseModule.forFeature([
          { name: OUTBOX_ENTRY_MODEL, schema: OutboxEntrySchema },
        ]),
      ],
      providers: [
        MongoOutboxStore,
        MongoUnitOfWork,
        {
          provide: OUTBOX_WRITER_PORT,
          useExisting: MongoOutboxStore,
        },
        {
          provide: OUTBOX_DELIVERY_PORT,
          useExisting: MongoOutboxStore,
        },
        {
          provide: UNIT_OF_WORK_PORT,
          useExisting: MongoUnitOfWork,
        },
        {
          provide: OPTIONAL_EVENT_CONSUMER_TOKENS,
          useValue: options.optionalConsumers ?? [],
        },
        {
          provide: EVENT_CONSUMER_PORTS,
          useFactory: (...consumers: EventConsumerPort[]) => consumers,
          inject: [...options.consumers],
        },
        {
          provide: EventConsumerRegistry,
          useFactory: (consumers: readonly EventConsumerPort[]) =>
            new EventConsumerRegistry(consumers),
          inject: [EVENT_CONSUMER_PORTS],
        },
        {
          provide: EVENT_CONSUMER_DISPATCH_PORT,
          useExisting: EventConsumerRegistry,
        },
        {
          provide: OutboxRelayService,
          useFactory: (
            outbox: MongoOutboxStore,
            dispatch: EventConsumerDispatchPort,
          ) => new OutboxRelayService(outbox, dispatch),
          inject: [OUTBOX_DELIVERY_PORT, EVENT_CONSUMER_DISPATCH_PORT],
        },
      ],
      exports: [
        OUTBOX_WRITER_PORT,
        OUTBOX_DELIVERY_PORT,
        UNIT_OF_WORK_PORT,
        EVENT_CONSUMER_DISPATCH_PORT,
        OutboxRelayService,
      ],
    };
  }
}

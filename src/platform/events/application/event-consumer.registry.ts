import type {
  EventConsumerDispatchPort,
  EventConsumerPort,
  EventConsumerRegistration,
} from './ports/event-consumer.port';
import type { BusinessFactEnvelope } from '../domain/business-fact-envelope';

/** Explicit allowlist registry for consumers supported by module composition. */
export class EventConsumerRegistry implements EventConsumerDispatchPort {
  private readonly consumersById = new Map<
    string,
    {
      readonly subscriptions: readonly EventConsumerPort['subscriptions'][number][];
      readonly retryPolicy?: EventConsumerPort['retryPolicy'];
      readonly handle: EventConsumerPort['handle'];
    }
  >();
  private readonly consumerRegistrations: readonly EventConsumerRegistration[];

  /**
   * Validates and indexes the consumers explicitly provided at composition.
   * @param consumers Consumer implementations exported by imported Nest modules.
   * @example `new EventConsumerRegistry([auditConsumer])`
   */
  constructor(consumers: readonly EventConsumerPort[]) {
    const registrations: EventConsumerRegistration[] = [];

    for (const consumer of consumers) {
      const consumerId = consumer.consumerId.trim();
      if (consumerId.length === 0) {
        throw new TypeError('Consumer identifiers must not be empty');
      }
      if (this.consumersById.has(consumerId)) {
        throw new Error(
          `Consumer identifier "${consumerId}" is registered more than once`,
        );
      }
      const subscriptions = consumer.subscriptions.map((subscription) => {
        if (
          subscription.eventType.trim().length === 0 ||
          subscription.eventType.includes('*')
        ) {
          throw new TypeError(
            `Consumer "${consumerId}" must declare explicit event types`,
          );
        }
        if (
          !Number.isSafeInteger(subscription.eventVersion) ||
          subscription.eventVersion < 1
        ) {
          throw new TypeError(
            `Consumer "${consumerId}" has an invalid event version`,
          );
        }
        return {
          eventType: subscription.eventType,
          eventVersion: subscription.eventVersion,
        };
      });
      const retryPolicy = consumer.retryPolicy;
      if (
        retryPolicy &&
        (!Number.isSafeInteger(retryPolicy.maxAttempts) ||
          retryPolicy.maxAttempts < 1 ||
          retryPolicy.retryDelaysMs.length !== retryPolicy.maxAttempts - 1 ||
          retryPolicy.retryDelaysMs.some(
            (delay) => !Number.isSafeInteger(delay) || delay < 1,
          ))
      ) {
        throw new TypeError(
          `Consumer "${consumerId}" has an invalid retry policy`,
        );
      }
      const subscriptionKeys = subscriptions.map(
        ({ eventType, eventVersion }) => `${eventType}:${eventVersion}`,
      );
      if (new Set(subscriptionKeys).size !== subscriptionKeys.length) {
        throw new Error(
          `Consumer "${consumerId}" declares a subscription more than once`,
        );
      }

      this.consumersById.set(consumerId, {
        subscriptions,
        ...(retryPolicy === undefined
          ? {}
          : {
              retryPolicy: {
                maxAttempts: retryPolicy.maxAttempts,
                retryDelaysMs: [...retryPolicy.retryDelaysMs],
              },
            }),
        handle: (fact) => consumer.handle(fact),
      });
      registrations.push({
        consumerId,
        subscriptions,
        ...(retryPolicy === undefined
          ? {}
          : {
              retryPolicy: {
                maxAttempts: retryPolicy.maxAttempts,
                retryDelaysMs: [...retryPolicy.retryDelaysMs],
              },
            }),
      });
    }

    this.consumerRegistrations = registrations;
  }

  /**
   * @returns A defensive snapshot of registered subscriptions.
   * @example `registry.registrations()`
   */
  registrations(): readonly EventConsumerRegistration[] {
    return this.consumerRegistrations.map((registration) => ({
      consumerId: registration.consumerId,
      subscriptions: registration.subscriptions.map((subscription) => ({
        eventType: subscription.eventType,
        eventVersion: subscription.eventVersion,
      })),
      ...(registration.retryPolicy === undefined
        ? {}
        : {
            retryPolicy: {
              maxAttempts: registration.retryPolicy.maxAttempts,
              retryDelaysMs: [...registration.retryPolicy.retryDelaysMs],
            },
          }),
    }));
  }

  /**
   * Invokes a registered consumer only when it declared the fact version.
   * @param consumerId Explicitly registered consumer identifier.
   * @param fact Versioned Business Fact to dispatch.
   * @returns Promise settled with the consumer's durable handling result.
   * @example `await registry.dispatch('audit', fact)`
   */
  async dispatch(
    consumerId: string,
    fact: BusinessFactEnvelope,
  ): Promise<void> {
    const registeredConsumer = this.consumersById.get(consumerId);
    if (!registeredConsumer) {
      throw new Error(`Consumer "${consumerId}" is not registered`);
    }

    const isSupported = registeredConsumer.subscriptions.some(
      (subscription) =>
        subscription.eventType === fact.event_type &&
        subscription.eventVersion === fact.event_version,
    );
    if (!isSupported) {
      throw new Error(
        `Consumer "${consumerId}" does not support ${fact.event_type} version ${fact.event_version}`,
      );
    }

    await registeredConsumer.handle(fact);
  }
}

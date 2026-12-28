export const REALTIME_TOPICS = [
  'incidents',
  'fleet.agents',
  'fleet.deployments',
  'fleet.operations',
  'maintenance',
  'notifications',
] as const;

export type RealtimeTopic = (typeof REALTIME_TOPICS)[number];

const realtimeTopicSet: ReadonlySet<string> = new Set(REALTIME_TOPICS);

export function isRealtimeTopic(value: string): value is RealtimeTopic {
  return realtimeTopicSet.has(value);
}

export interface RealtimeEventEnvelope<T = Record<string, unknown>> {
  readonly event_id: string;
  readonly topic: RealtimeTopic;
  readonly type: string;
  readonly occurred_at: string;
  readonly entity_id?: string;
  readonly payload: T;
}

export const REALTIME_EVENT_PUBLISHER_PORT = Symbol(
  'REALTIME_EVENT_PUBLISHER_PORT',
);

export interface PlatformRealtimePublisherPort {
  publish<T = Record<string, unknown>>(
    event: RealtimeEventEnvelope<T>,
  ): Promise<void>;
}

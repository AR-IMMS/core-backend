import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  FLEET_EVENTS_STREAM,
  FLEET_SUBJECT_AGENT_ASSIGNMENT_UPDATED,
  FLEET_SUBJECT_AGENT_CONNECTIVITY_CHANGED,
  FLEET_SUBJECT_AGENT_STALE,
  FLEET_SUBJECT_DEPLOYMENT_UPDATED,
  FLEET_SUBJECT_INVITATION_CHANGED,
  FLEET_SUBJECT_OPERATION_UPDATED,
  NatsJetStreamService,
} from '@platform/nats';
import {
  REALTIME_EVENT_PUBLISHER_PORT,
  type PlatformRealtimePublisherPort,
  type RealtimeTopic,
} from '@platform/realtime';
import type { ConsumerMessages } from 'nats';
import { randomUUID } from 'node:crypto';
import {
  BINDING_PROJECTION_PORT,
  type BindingProjectionPort,
} from '../../application/binding/binding-projection.port';

interface FleetRealtimeMessage {
  readonly event_id?: string;
  readonly event_type?: string;
  readonly occurred_at?: string;
  readonly deployment_id?: string;
  readonly operation_id?: string;
  readonly agent_id?: string;
  readonly invitation_id?: string;
  readonly data?: Record<string, unknown>;
}

interface BridgeRoute {
  readonly durableName: string;
  readonly filterSubject: string;
  readonly topic: RealtimeTopic;
  readonly sseEventType: string;
  readonly entityKey:
    'deployment_id' | 'operation_id' | 'agent_id' | 'invitation_id';
}

const BRIDGE_ROUTES: readonly BridgeRoute[] = [
  {
    durableName: 'core-backend-realtime-deployments',
    filterSubject: FLEET_SUBJECT_DEPLOYMENT_UPDATED,
    topic: 'fleet.deployments',
    sseEventType: FLEET_SUBJECT_DEPLOYMENT_UPDATED,
    entityKey: 'deployment_id',
  },
  {
    durableName: 'core-backend-realtime-operations',
    filterSubject: FLEET_SUBJECT_OPERATION_UPDATED,
    topic: 'fleet.operations',
    sseEventType: FLEET_SUBJECT_OPERATION_UPDATED,
    entityKey: 'operation_id',
  },
  {
    durableName: 'core-backend-realtime-connectivity',
    filterSubject: FLEET_SUBJECT_AGENT_CONNECTIVITY_CHANGED,
    topic: 'fleet.agents',
    sseEventType: 'agent.connectivity_changed',
    entityKey: 'agent_id',
  },
  {
    durableName: 'core-backend-realtime-assignments',
    filterSubject: FLEET_SUBJECT_AGENT_ASSIGNMENT_UPDATED,
    topic: 'fleet.agents',
    sseEventType: 'agent.assignment_updated',
    entityKey: 'agent_id',
  },
  {
    durableName: 'core-backend-realtime-invitations',
    filterSubject: FLEET_SUBJECT_INVITATION_CHANGED,
    topic: 'fleet.agents',
    sseEventType: 'invitation.changed',
    entityKey: 'invitation_id',
  },
  {
    durableName: 'core-backend-realtime-stale',
    filterSubject: FLEET_SUBJECT_AGENT_STALE,
    topic: 'fleet.agents',
    sseEventType: 'agent.stale',
    entityKey: 'agent_id',
  },
];

/**
 * Bridges fleet-manager lifecycle and progress events from `FLEET_EVENTS`
 * onto the unified `PLATFORM_REALTIME` SSE bus.
 */
@Injectable()
export class FleetRealtimeBridgeConsumer
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(FleetRealtimeBridgeConsumer.name);
  private readonly consumers: ConsumerMessages[] = [];
  private loops: Promise<void>[] = [];

  constructor(
    private readonly nats: NatsJetStreamService,
    @Optional()
    @Inject(REALTIME_EVENT_PUBLISHER_PORT)
    private readonly realtime?: PlatformRealtimePublisherPort,
    @Optional()
    @Inject(BINDING_PROJECTION_PORT)
    private readonly bindings?: BindingProjectionPort,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.nats.isEnabled() || !this.realtime) {
      return;
    }
    const loops: Promise<void>[] = [];
    for (const route of BRIDGE_ROUTES) {
      const stream = await this.nats.consumeDurable({
        stream: FLEET_EVENTS_STREAM,
        durableName: route.durableName,
        filterSubject: route.filterSubject,
        ackWaitMs: 15_000,
        maxDeliver: 5,
      });
      this.consumers.push(stream);
      loops.push(this.consumeLoop(stream, route));
    }
    this.loops = loops;
  }

  /** Exposed for unit tests to verify enrichment and mapping per bridged route. */
  async bridgeRawMessage(
    raw: Uint8Array | string,
    route: BridgeRoute,
  ): Promise<void> {
    if (!this.realtime) {
      return;
    }
    const text =
      typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8');
    const parsed = JSON.parse(text) as FleetRealtimeMessage;
    const basePayload =
      parsed.data && typeof parsed.data === 'object'
        ? { ...parsed.data }
        : { ...parsed };
    const occurredAt =
      parsed.occurred_at ??
      asNonEmptyString(basePayload.occurred_at) ??
      new Date().toISOString();

    const entityId =
      asNonEmptyString(parsed[route.entityKey]) ??
      asNonEmptyString(basePayload[route.entityKey]);

    const payload = await this.normalizePayload(route, basePayload, occurredAt);

    await this.realtime.publish({
      event_id: parsed.event_id ?? `fleet-${randomUUID()}`,
      topic: route.topic,
      type:
        route.topic === 'fleet.agents'
          ? route.sseEventType
          : (parsed.event_type ?? route.sseEventType),
      occurred_at: occurredAt,
      entity_id: entityId,
      payload,
    });
  }

  private async normalizePayload(
    route: BridgeRoute,
    basePayload: Record<string, unknown>,
    occurredAt: string,
  ): Promise<Record<string, unknown>> {
    if (route.topic !== 'fleet.agents') {
      return basePayload;
    }

    if (route.sseEventType === 'agent.connectivity_changed') {
      const agentId = asNonEmptyString(basePayload.agent_id);
      const enrollmentId = asNonEmptyString(basePayload.enrollment_id);
      let nodeId = asNonEmptyString(basePayload.node_id) ?? null;
      if (!nodeId && agentId && this.bindings?.findActiveByAgentId) {
        try {
          const binding = await this.bindings.findActiveByAgentId(
            agentId,
            enrollmentId,
          );
          nodeId = binding?.nodeId ?? null;
        } catch {
          nodeId = null;
        }
      }
      return {
        topic: 'fleet.agents',
        agent_id: agentId ?? null,
        node_id: nodeId,
        connectivity: basePayload.connectivity ?? null,
        last_seen_at: basePayload.last_seen_at ?? null,
        occurred_at: occurredAt,
      };
    }

    if (route.sseEventType === 'agent.assignment_updated') {
      return {
        topic: 'fleet.agents',
        agent_id: basePayload.agent_id ?? null,
        desired_revision_id: basePayload.desired_revision_id ?? null,
        state: basePayload.state ?? null,
        managed_by: basePayload.managed_by ?? null,
        ...(basePayload.last_error !== undefined
          ? { last_error: basePayload.last_error }
          : {}),
        occurred_at: occurredAt,
      };
    }

    if (route.sseEventType === 'invitation.changed') {
      return {
        topic: 'fleet.agents',
        node_id: basePayload.node_id ?? null,
        invitation_id: basePayload.invitation_id ?? null,
        status: basePayload.status ?? null,
        occurred_at: occurredAt,
      };
    }

    return {
      topic: 'fleet.agents',
      ...basePayload,
      occurred_at: occurredAt,
    };
  }

  private async consumeLoop(
    stream: ConsumerMessages,
    route: BridgeRoute,
  ): Promise<void> {
    try {
      for await (const msg of stream) {
        try {
          await this.bridgeRawMessage(msg.data, route);
          msg.ack();
        } catch (error) {
          this.logger.warn(
            `Failed to bridge ${msg.subject} to realtime SSE: ${error instanceof Error ? error.message : String(error)}`,
          );
          msg.nak(3_000);
        }
      }
    } catch (error) {
      this.logger.warn(
        `Fleet realtime bridge loop (${route.durableName}) exited: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(this.consumers.map((c) => c.close()));
    await Promise.all(this.loops.map((p) => p.catch(() => undefined)));
  }
}

export { BRIDGE_ROUTES };

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

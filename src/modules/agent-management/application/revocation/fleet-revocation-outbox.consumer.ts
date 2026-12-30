import type { BusinessFactEnvelope, EventConsumerPort } from '@platform/events';
import { FLEET_SUBJECT_AGENT_REVOKED } from '@platform/nats';
import type { PlatformRealtimePublisherPort } from '@platform/realtime';
import {
  FLEET_AGENT_REVOKED_EVENT_TYPE,
  FLEET_AGENT_REVOKED_EVENT_VERSION,
  FLEET_REVOCATION_REASONS,
  type FleetAgentRevokedPayload,
  type FleetRevocationReason,
} from '../../contracts';
import { FleetNotFoundError } from '../ports/fleet/fleet-errors';
import type { FleetRevocationPort } from '../ports/fleet/fleet-revocation.port';

export interface FleetRevocationNatsPublisher {
  isEnabled(): boolean;
  publishEvent(subject: string, payload: unknown, msgID: string): Promise<void>;
}

/** Dispatches local agent revocation outbox facts to NATS JetStream or gRPC fallback. */
export class FleetRevocationOutboxConsumer implements EventConsumerPort {
  readonly consumerId = 'fleet-revocation';
  readonly subscriptions = [
    {
      eventType: FLEET_AGENT_REVOKED_EVENT_TYPE,
      eventVersion: FLEET_AGENT_REVOKED_EVENT_VERSION,
    },
  ] as const;

  constructor(
    private readonly revocations: FleetRevocationPort,
    private readonly nats?: FleetRevocationNatsPublisher,
    private readonly realtime?: PlatformRealtimePublisherPort,
  ) {}

  async handle(fact: BusinessFactEnvelope): Promise<void> {
    if (
      fact.event_type !== FLEET_AGENT_REVOKED_EVENT_TYPE ||
      fact.event_version !== FLEET_AGENT_REVOKED_EVENT_VERSION
    ) {
      throw new TypeError(
        `FleetRevocationOutboxConsumer only accepts ${FLEET_AGENT_REVOKED_EVENT_TYPE} v1`,
      );
    }

    const payload = parseRevokedPayload(fact.payload);
    if (this.nats?.isEnabled()) {
      await this.nats.publishEvent(
        FLEET_SUBJECT_AGENT_REVOKED,
        {
          event_id: fact.event_id,
          event_type: fact.event_type,
          event_version: fact.event_version,
          occurred_at: fact.occurred_at,
          payload,
        },
        fact.event_id,
      );
      await this.publishRealtimeRevoked(fact, payload);
      return;
    }

    try {
      await this.revocations.revokeAgent({
        ...(payload.agent_id !== null && payload.enrollment_id !== null
          ? {
              agentId: payload.agent_id,
              enrollmentId: payload.enrollment_id,
            }
          : {}),
        nodeId: payload.node_id,
        reason: payload.reason,
        actor: {
          actorId: payload.revoked_by || 'system:outbox',
          requestId: fact.context?.request_id ?? fact.event_id,
        },
      });
    } catch (error) {
      if (error instanceof FleetNotFoundError) {
        await this.publishRealtimeRevoked(fact, payload);
        return;
      }
      throw error;
    }
    await this.publishRealtimeRevoked(fact, payload);
  }

  private async publishRealtimeRevoked(
    fact: BusinessFactEnvelope,
    payload: FleetAgentRevokedPayload,
  ): Promise<void> {
    if (!this.realtime) {
      return;
    }
    try {
      await this.realtime.publish({
        event_id: `agent-revoked:${fact.event_id}`,
        topic: 'fleet.agents',
        type: 'agent.revoked',
        occurred_at: fact.occurred_at,
        entity_id: payload.agent_id ?? payload.node_id,
        payload: {
          topic: 'fleet.agents',
          ...(payload.agent_id ? { agent_id: payload.agent_id } : {}),
          node_id: payload.node_id,
          status: 'REVOKED',
          reason: payload.reason,
          occurred_at: fact.occurred_at,
        },
      });
    } catch {
      // Best-effort SSE broadcast; revocation already dispatched.
    }
  }
}

function parseRevokedPayload(raw: unknown): FleetAgentRevokedPayload {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new TypeError('FleetAgentRevoked payload must be an object');
  }
  const obj = raw as Record<string, unknown>;
  const nodeId = nonEmptyString(obj.node_id, 'node_id');
  const reason = parseReason(obj.reason);
  const revokedBy = nonEmptyString(obj.revoked_by, 'revoked_by');
  const bindingId = nullableString(obj.binding_id, 'binding_id');
  const agentId = nullableString(obj.agent_id, 'agent_id');
  const enrollmentId = nullableString(obj.enrollment_id, 'enrollment_id');
  if ((agentId === null) !== (enrollmentId === null)) {
    throw new TypeError(
      'FleetAgentRevoked agent_id and enrollment_id must both be set or both be null',
    );
  }
  return {
    binding_id: bindingId,
    agent_id: agentId,
    enrollment_id: enrollmentId,
    node_id: nodeId,
    reason,
    revoked_by: revokedBy,
  };
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(
      `FleetAgentRevoked ${label} must be a non-empty string`,
    );
  }
  return value;
}

function nullableString(value: unknown, label: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return nonEmptyString(value, label);
}

function parseReason(value: unknown): FleetRevocationReason {
  if (
    typeof value === 'string' &&
    (FLEET_REVOCATION_REASONS as readonly string[]).includes(value)
  ) {
    return value as FleetRevocationReason;
  }
  throw new TypeError('FleetAgentRevoked reason is invalid');
}

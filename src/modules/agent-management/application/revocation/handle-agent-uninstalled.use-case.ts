import { randomUUID } from 'node:crypto';
import type {
  AuditFactV2,
  OutboxWriterPort,
  UnitOfWorkPort,
} from '@platform/events';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
} from '@platform/events';
import type { PlatformRealtimePublisherPort } from '@platform/realtime';
import type { AssetAgentProjectionCommands } from '@modules/asset-topology/contracts';
import { FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR } from '../../contracts';
import type { BindingProjectionPort } from '../binding/binding-projection.port';

export interface AgentUninstalledInput {
  readonly eventId: string;
  readonly agentId: string;
  readonly enrollmentId: string;
  readonly nodeId?: string;
  readonly reason: string;
  readonly agentVersion?: string;
  readonly purge?: boolean;
  readonly occurredAt: string;
}

export interface AgentUninstalledOutcome {
  readonly revoked: boolean;
  readonly assetId: string | null;
}

/**
 * Handles Fleet-originated `fleet.agent.uninstalled` events idempotently.
 * Intentionally does NOT emit `FleetAgentRevokedFact` to avoid echo loops
 * back to Fleet Manager.
 */
export class HandleAgentUninstalledUseCase {
  constructor(
    private readonly bindings: BindingProjectionPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly outbox: OutboxWriterPort,
    private readonly assetAgentProjection?: AssetAgentProjectionCommands,
    private readonly realtime?: PlatformRealtimePublisherPort,
    private readonly now: () => Date = () => new Date(),
    private readonly generateId: () => string = randomUUID,
  ) {}

  async execute(
    input: AgentUninstalledInput,
  ): Promise<AgentUninstalledOutcome> {
    const outcome = await this.unitOfWork.run<AgentUninstalledOutcome>(
      async (context) => {
        let binding = await this.bindings.findActiveByAgentId?.(
          input.agentId,
          input.enrollmentId,
          context,
        );
        if (!binding && input.nodeId) {
          const activeOnNode = await this.bindings.findActiveForNode?.(
            input.nodeId,
            context,
          );
          if (activeOnNode?.installationId === input.agentId) {
            binding = activeOnNode;
          }
        }
        if (!binding) {
          return { revoked: false, assetId: null };
        }
        if (!this.bindings.revokeActive) {
          throw new Error('Binding projection does not support revokeActive');
        }
        const revokedAt = this.now();
        const res = await this.bindings.revokeActive(
          { bindingId: binding.bindingId, revokedAt },
          context,
        );
        if (res !== 'REVOKED') {
          return { revoked: false, assetId: binding.nodeId };
        }

        if (this.assetAgentProjection && binding.fleetBindingId) {
          await this.assetAgentProjection.clearActiveAgent(
            {
              assetId: binding.nodeId,
              agentId: binding.installationId,
              bindingGeneration: binding.fleetBindingId,
            },
            context,
          );
        }

        const auditFact: AuditFactV2 = {
          event_id: this.generateId(),
          event_type: AUDIT_FACT_EVENT_TYPE,
          event_version: AUDIT_FACT_EVENT_VERSION_V2,
          producer: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.producer,
          occurred_at: revokedAt.toISOString(),
          resource: {
            type: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.resourceType,
            id: binding.bindingId,
            sequence: 2,
          },
          payload: {
            actor: { type: 'system', id: 'system:agent-uninstall' },
            action: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.actions[1],
            changes: [
              { field: 'status', before: 'active', after: 'revoked' },
              { field: 'node_id', after: binding.nodeId },
              {
                field: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.agentIdField,
                after: binding.installationId,
              },
              { field: 'invitation_id', after: binding.invitationId },
              { field: 'reason', after: input.reason || 'AGENT_UNINSTALLED' },
              ...(input.agentVersion
                ? [{ field: 'agent_version', after: input.agentVersion }]
                : []),
            ],
          },
          context: { request_id: input.eventId },
        };
        await this.outbox.append(auditFact, context);

        return { revoked: true, assetId: binding.nodeId };
      },
    );

    if (outcome.revoked && this.realtime) {
      try {
        await this.realtime.publish({
          event_id: `agent-uninstalled:${input.agentId}:${input.enrollmentId}`,
          topic: 'fleet.agents',
          type: 'agent.uninstalled',
          occurred_at: input.occurredAt,
          entity_id: input.agentId,
          payload: {
            topic: 'fleet.agents',
            agent_id: input.agentId,
            enrollment_id: input.enrollmentId,
            node_id: outcome.assetId ?? input.nodeId ?? null,
            reason: input.reason || 'AGENT_UNINSTALLED',
            purge: Boolean(input.purge),
            occurred_at: input.occurredAt,
          },
        });
      } catch {
        // Best-effort SSE broadcast; DB revocation already committed.
      }
    }

    return outcome;
  }
}

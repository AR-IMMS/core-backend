import { randomUUID } from 'node:crypto';
import type {
  AuditFactV2,
  OutboxWriterPort,
  UnitOfWorkContext,
  UnitOfWorkPort,
} from '@platform/events';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
} from '@platform/events';
import type { PlatformRealtimePublisherPort } from '@platform/realtime';
import type { AssetAgentProjectionCommands } from '@modules/asset-topology/contracts';
import {
  FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR,
  FLEET_AGENT_REVOKED_EVENT_TYPE,
  FLEET_AGENT_REVOKED_EVENT_VERSION,
  type AgentBindingCommands,
  type FleetAgentRevokedFact,
  type RevokeNodeAgentInTxInput,
  type RevokeNodeAgentInTxResult,
} from '../../contracts';
import type { AgentBinding } from '../binding/binding.types';
import type { BindingProjectionPort } from '../binding/binding-projection.port';
import {
  FleetConflictError,
  FleetNotFoundError,
} from '../ports/fleet/fleet-errors';
import type { FleetRevocationPort } from '../ports/fleet/fleet-revocation.port';
import type { FleetActorContext } from '../ports/fleet/fleet.types';

/**
 * Unlinks / revokes an enrolled agent locally in a MongoDB transaction and
 * emits a `FleetAgentRevokedFact` to `platform_outbox` for durable Fleet
 * revocation (NATS JetStream), then performs a best-effort short-timeout
 * synchronous gRPC `RevokeAgent` call after commit so Fleet reflects
 * `REVOKED`/`OFFLINE` immediately when reachable.
 */
export class UnlinkAgentBindingUseCase implements AgentBindingCommands {
  constructor(
    private readonly bindings: BindingProjectionPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly outbox: OutboxWriterPort,
    private readonly now: () => Date = () => new Date(),
    private readonly generateId: () => string = randomUUID,
    private readonly assetAgentProjection?: AssetAgentProjectionCommands,
    private readonly fleetRevocations?: FleetRevocationPort,
    private readonly syncRevokeTimeoutMs = 2_500,
    private readonly onSyncRevokeError?: (
      binding: AgentBinding,
      error: unknown,
    ) => void,
    private readonly realtime?: PlatformRealtimePublisherPort,
  ) {}

  async executeByBindingId(
    bindingId: string,
    actor: FleetActorContext,
  ): Promise<void> {
    const revokedOutcome = await this.unitOfWork.run<{
      readonly binding: AgentBinding;
      readonly revFactEventId: string;
      readonly occurredAt: string;
    } | null>(async (context) => {
      const binding = await this.bindings.findByBindingId(bindingId, context);
      if (!binding) {
        throw new FleetNotFoundError();
      }
      if (binding.status === 'revoked') {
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
        return null;
      }
      const emitted = await this.revokeActiveBindingAndEmit(
        binding,
        'MANUAL_UNLINK',
        actor.actorId,
        actor.requestId,
        true,
        context,
      );
      return emitted ? { binding, ...emitted } : null;
    });

    if (revokedOutcome && this.realtime) {
      try {
        await this.realtime.publish({
          event_id: `agent-revoked:${revokedOutcome.revFactEventId}`,
          topic: 'fleet.agents',
          type: 'agent.revoked',
          occurred_at: revokedOutcome.occurredAt,
          entity_id: revokedOutcome.binding.installationId,
          payload: {
            topic: 'fleet.agents',
            agent_id: revokedOutcome.binding.installationId,
            node_id: revokedOutcome.binding.nodeId,
            status: 'REVOKED',
            reason: 'MANUAL_UNLINK',
            occurred_at: revokedOutcome.occurredAt,
          },
        });
      } catch {
        // Best-effort SSE broadcast; revocation already committed.
      }
    }

    if (revokedOutcome && this.fleetRevocations) {
      const revokedBinding = revokedOutcome.binding;
      try {
        await this.fleetRevocations.revokeAgent({
          ...(revokedBinding.installationId && revokedBinding.fleetBindingId
            ? {
                agentId: revokedBinding.installationId,
                enrollmentId: revokedBinding.fleetBindingId,
              }
            : {}),
          nodeId: revokedBinding.nodeId,
          reason: 'MANUAL_UNLINK',
          actor,
          timeoutMs: this.syncRevokeTimeoutMs,
          retryable: false,
        });
      } catch (error) {
        this.onSyncRevokeError?.(revokedBinding, error);
      }
    }
  }

  async revokeNodeAgentInTx(
    input: RevokeNodeAgentInTxInput,
    context: UnitOfWorkContext,
  ): Promise<RevokeNodeAgentInTxResult> {
    const active = await this.bindings.findActiveForNode?.(
      input.nodeId,
      context,
    );
    if (!active) {
      const revFact: FleetAgentRevokedFact = {
        event_id: this.generateId(),
        event_type: FLEET_AGENT_REVOKED_EVENT_TYPE,
        event_version: FLEET_AGENT_REVOKED_EVENT_VERSION,
        producer: 'agent-management',
        occurred_at: this.now().toISOString(),
        resource: {
          type: 'fleet.binding',
          id: `node:${input.nodeId}`,
          sequence: 1,
        },
        payload: {
          binding_id: null,
          agent_id: null,
          enrollment_id: null,
          node_id: input.nodeId,
          reason: input.reason,
          revoked_by: input.actorId,
        },
        context: input.requestId ? { request_id: input.requestId } : {},
      };
      await this.outbox.append(revFact, context);
      return {
        hadActiveBinding: false,
        bindingId: null,
        agentId: null,
        enrollmentId: null,
      };
    }

    await this.revokeActiveBindingAndEmit(
      active,
      input.reason,
      input.actorId,
      input.requestId,
      input.clearAssetAgentProjection !== false,
      context,
    );
    return {
      hadActiveBinding: true,
      bindingId: active.bindingId,
      agentId: active.installationId,
      enrollmentId: active.fleetBindingId ?? null,
    };
  }

  private async revokeActiveBindingAndEmit(
    binding: AgentBinding,
    reason: RevokeNodeAgentInTxInput['reason'],
    actorId: string,
    requestId: string,
    clearProjection: boolean,
    context: UnitOfWorkContext,
  ): Promise<{
    readonly revFactEventId: string;
    readonly occurredAt: string;
  } | null> {
    if (!this.bindings.revokeActive) {
      throw new FleetConflictError('FLEET_BINDING_REVOKE_UNSUPPORTED');
    }
    const revokedAt = this.now();
    const res = await this.bindings.revokeActive(
      { bindingId: binding.bindingId, revokedAt },
      context,
    );
    if (res === 'NOT_FOUND') {
      throw new FleetNotFoundError();
    }
    if (res === 'ALREADY_REVOKED') {
      return null;
    }

    if (
      clearProjection &&
      this.assetAgentProjection &&
      binding.fleetBindingId
    ) {
      await this.assetAgentProjection.clearActiveAgent(
        {
          assetId: binding.nodeId,
          agentId: binding.installationId,
          bindingGeneration: binding.fleetBindingId,
        },
        context,
      );
    }

    const revFactEventId = this.generateId();
    const occurredAt = revokedAt.toISOString();
    const revFact: FleetAgentRevokedFact = {
      event_id: revFactEventId,
      event_type: FLEET_AGENT_REVOKED_EVENT_TYPE,
      event_version: FLEET_AGENT_REVOKED_EVENT_VERSION,
      producer: 'agent-management',
      occurred_at: occurredAt,
      resource: {
        type: 'fleet.binding',
        id: binding.bindingId,
        sequence: 2,
      },
      payload: {
        binding_id: binding.bindingId,
        agent_id: binding.installationId,
        enrollment_id: binding.fleetBindingId ?? null,
        node_id: binding.nodeId,
        reason,
        revoked_by: actorId,
      },
      context: requestId ? { request_id: requestId } : {},
    };
    await this.outbox.append(revFact, context);

    const auditFact: AuditFactV2 = {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.producer,
      occurred_at: occurredAt,
      resource: {
        type: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.resourceType,
        id: binding.bindingId,
        sequence: 2,
      },
      payload: {
        actor: { type: 'user', id: actorId },
        action: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.actions[1],
        changes: [
          { field: 'status', before: 'active', after: 'revoked' },
          { field: 'node_id', after: binding.nodeId },
          {
            field: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.agentIdField,
            after: binding.installationId,
          },
          { field: 'invitation_id', after: binding.invitationId },
          { field: 'reason', after: reason },
        ],
      },
      context: requestId ? { request_id: requestId } : {},
    };
    await this.outbox.append(auditFact, context);
    return { revFactEventId, occurredAt };
  }
}

import { createHash, randomUUID } from 'node:crypto';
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
import {
  FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR,
  FLEET_AGENT_REVOKED_EVENT_TYPE,
  FLEET_AGENT_REVOKED_EVENT_VERSION,
  type FleetAgentRevokedFact,
  type FleetRevocationReason,
} from '../../contracts';
import type { BindingProjectionPort } from '../binding/binding-projection.port';
import { FleetConflictError } from '../ports/fleet/fleet-errors';
import type { NodeEligibilityPort } from '../ports/node-eligibility.port';
import type { EnrollmentCompletedEvent } from './enrollment-completed.event';

export type HandleEnrollmentCompletedOutcome = {
  readonly outcome: 'BOUND' | 'HISTORICAL' | 'SELF_HEAL_REVOKED';
};

export class HandleEnrollmentCompletedUseCase {
  constructor(
    private readonly nodes: NodeEligibilityPort,
    private readonly bindings: BindingProjectionPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly outbox: OutboxWriterPort,
    private readonly now: () => Date = () => new Date(),
    private readonly generateId: () => string = randomUUID,
    private readonly assetAgentProjection?: AssetAgentProjectionCommands,
    private readonly realtime?: PlatformRealtimePublisherPort,
  ) {}

  async executeEvent(
    event: EnrollmentCompletedEvent,
  ): Promise<HandleEnrollmentCompletedOutcome> {
    const data = event.data;
    const target = {
      bindingId: `fleet:${data.invitation_id}`,
      invitationId: data.invitation_id,
      installationId: data.installation_id,
      nodeId: data.node_id,
      fleetBindingId: data.fleet_binding_id,
    };

    const node = await this.nodes.getEligibility(target.nodeId);
    if (node.exists && node.lifecycleState === 'MAINTENANCE') {
      throw new FleetConflictError('NODE_STATE_CHANGED_DURING_ENROLLMENT');
    }
    const selfHealReason = classifyZombieEnrollment(node);
    if (selfHealReason) {
      await this.unitOfWork.run(async (context) => {
        const revFact: FleetAgentRevokedFact = {
          event_id: selfHealEventId(target.fleetBindingId),
          event_type: FLEET_AGENT_REVOKED_EVENT_TYPE,
          event_version: FLEET_AGENT_REVOKED_EVENT_VERSION,
          producer: 'agent-management',
          occurred_at: this.now().toISOString(),
          resource: {
            type: 'fleet.binding',
            id: target.bindingId,
            sequence: 1,
          },
          payload: {
            binding_id: null,
            agent_id: target.installationId,
            enrollment_id: target.fleetBindingId,
            node_id: target.nodeId,
            reason: selfHealReason,
            revoked_by: 'system:enrollment-self-heal',
          },
          context: { request_id: event.event_id },
        };
        await this.outbox.append(revFact, context);
      });
      return { outcome: 'SELF_HEAL_REVOKED' };
    }

    let created = false;
    let occurredAt = '';
    const outcome = await this.unitOfWork.run<HandleEnrollmentCompletedOutcome>(
      async (context) => {
        const result = await this.bindings.upsert(
          {
            ...target,
            createdAt: this.now(),
          },
          context,
        );
        if (result === 'REVOKED') {
          return { outcome: 'HISTORICAL' } as const;
        }
        if (result === 'CONFLICT') {
          throw new FleetConflictError('FLEET_EVENT_IDENTITY_MISMATCH');
        }
        if (this.assetAgentProjection) {
          await this.assetAgentProjection.setActiveAgent(
            {
              assetId: target.nodeId,
              agentId: target.installationId,
              bindingGeneration: target.fleetBindingId,
            },
            context,
          );
        }
        if (result === 'CREATED') {
          created = true;
          occurredAt = this.now().toISOString();
          await this.outbox.append(
            this.auditFact(
              target.nodeId,
              target.invitationId,
              target.installationId,
              event.event_id,
            ),
            context,
          );
        }
        return { outcome: 'BOUND' } as const;
      },
    );

    if (created && this.realtime) {
      const ts = occurredAt || event.occurred_at;
      try {
        await this.realtime.publish({
          event_id: `agent-enrolled:${target.invitationId}:${target.installationId}`,
          topic: 'fleet.agents',
          type: 'agent.enrolled',
          occurred_at: ts,
          entity_id: target.installationId,
          payload: {
            topic: 'fleet.agents',
            agent_id: target.installationId,
            node_id: target.nodeId,
            invitation_id: target.invitationId,
            enrollment_id: target.fleetBindingId,
            occurred_at: ts,
          },
        });
      } catch {
        // Best-effort SSE broadcast; enrollment projection already committed.
      }
    }

    return outcome;
  }

  private auditFact(
    nodeId: string,
    invitationId: string,
    installationId: string,
    requestId: string,
  ): AuditFactV2 {
    return {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.producer,
      occurred_at: this.now().toISOString(),
      resource: {
        type: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.resourceType,
        id: `fleet:${invitationId}`,
        sequence: 1,
      },
      payload: {
        actor: { type: 'service', id: 'fleet-enrollment' },
        action: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.actions[0],
        changes: [
          { field: 'node_id', after: nodeId },
          { field: 'invitation_id', after: invitationId },
          {
            field: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.agentIdField,
            after: installationId,
          },
        ],
      },
      context: { request_id: requestId },
    };
  }
}

function selfHealEventId(enrollmentId: string): string {
  return createHash('sha256').update(`self-heal:${enrollmentId}`).digest('hex');
}

function classifyZombieEnrollment(node: {
  readonly exists: boolean;
  readonly active: boolean;
  readonly hasActivePlacement: boolean;
  readonly lifecycleState?: 'ACTIVE' | 'MAINTENANCE' | 'RETIRED' | null;
}): Extract<FleetRevocationReason, 'ASSET_PURGED' | 'ASSET_RETIRED'> | null {
  if (!node.exists) return 'ASSET_PURGED';
  if (
    node.lifecycleState === 'RETIRED' ||
    (!node.active && node.lifecycleState !== 'MAINTENANCE')
  ) {
    return 'ASSET_RETIRED';
  }
  return null;
}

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
import type { NodeEligibilityPort } from '../ports/node-eligibility.port';
import type { BindingProjectionPort } from '../binding/binding-projection.port';
import {
  AgentNodeNotEligibleError,
  AgentNodeNotFoundError,
} from './errors/node-eligibility.errors';
import type {
  FleetActorContext,
  FleetInvitationView,
} from '../ports/fleet/fleet.types';
import { FleetProtocolError } from '../ports/fleet/fleet-errors';
import type { FleetInvitationPort } from '../ports/fleet/fleet-invitation.port';
import type { FleetInstallationPort } from '../ports/fleet/fleet-installation.port';

const INVITATION_TTL_SECONDS = 600;

export interface FleetInvitationResult {
  readonly invitationId: string;
  readonly nodeId: string;
  readonly status: FleetInvitationView['status'];
  readonly expiresAt?: Date;
  readonly invitationToken?: string;
}

export class RequestFleetInvitationUseCase {
  constructor(
    private readonly nodes: NodeEligibilityPort,
    private readonly bindings: BindingProjectionPort,
    private readonly fleetInstallations: FleetInstallationPort,
    private readonly fleetInvitations: FleetInvitationPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly outbox: OutboxWriterPort,
    private readonly now: () => Date = () => new Date(),
    private readonly generateId: () => string = randomUUID,
  ) {}

  async execute(input: {
    readonly nodeId: string;
    readonly idempotencyKey: string;
    readonly targetAgentId?: string;
    readonly actor: FleetActorContext;
  }): Promise<FleetInvitationResult> {
    await this.assertNodeEligible(input.nodeId, input.actor);

    const invitation = await this.fleetInvitations.create({
      nodeId: input.nodeId,
      idempotencyKey: input.idempotencyKey,
      requestedTtlSeconds: INVITATION_TTL_SECONDS,
      ...(input.targetAgentId !== undefined
        ? { targetAgentId: input.targetAgentId }
        : {}),
      actor: input.actor,
    });

    if (invitation.status === 'PENDING' && !invitation.expiresAt) {
      throw new FleetProtocolError();
    }

    if (invitation.status === 'PENDING' && invitation.expiresAt) {
      const expiresAt = invitation.expiresAt;
      await this.unitOfWork.run((context) =>
        this.outbox.append(
          this.auditFact(
            input.nodeId,
            input.targetAgentId,
            { ...invitation, expiresAt },
            input.actor,
          ),
          context,
        ),
      );
    }

    return {
      invitationId: invitation.invitationId,
      nodeId: invitation.nodeId,
      status: invitation.status,
      ...(invitation.expiresAt ? { expiresAt: invitation.expiresAt } : {}),
      ...(invitation.status === 'PENDING' && invitation.invitationToken
        ? { invitationToken: invitation.invitationToken }
        : {}),
    };
  }

  private async assertNodeEligible(
    nodeId: string,
    actor: FleetActorContext,
  ): Promise<void> {
    const node = await this.nodes.getEligibility(nodeId);
    if (!node.exists) throw new AgentNodeNotFoundError();
    if (!node.active || !node.hasActivePlacement) {
      throw new AgentNodeNotEligibleError();
    }
    if (await this.bindings.hasActiveForNode(nodeId)) {
      throw new AgentNodeNotEligibleError();
    }
    const fleetBinding = await this.fleetInstallations.findActiveByNode({
      nodeId,
      actor,
    });
    if (fleetBinding?.status === 'ACTIVE') {
      throw new AgentNodeNotEligibleError();
    }
  }

  private auditFact(
    nodeId: string,
    targetAgentId: string | undefined,
    invitation: FleetInvitationView & { readonly expiresAt: Date },
    actor: FleetActorContext,
  ): AuditFactV2 {
    return {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: 'agent-management',
      occurred_at: this.now().toISOString(),
      resource: {
        type: 'agent-management.fleet-invitation',
        id: invitation.invitationId,
        sequence: 1,
      },
      payload: {
        actor: { type: 'user', id: actor.actorId },
        action: 'agent_management.fleet_invitation.created',
        changes: [
          { field: 'node_id', after: nodeId },
          ...(targetAgentId !== undefined
            ? [{ field: 'target_agent_id', after: targetAgentId }]
            : []),
          { field: 'invitation_id', after: invitation.invitationId },
          { field: 'expires_at', after: invitation.expiresAt.toISOString() },
        ],
      },
      context: { request_id: actor.requestId },
    };
  }
}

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
import type { FleetActorContext } from '../ports/fleet/fleet.types';
import type { FleetInvitationPort } from '../ports/fleet/fleet-invitation.port';

export class CancelFleetInvitationUseCase {
  constructor(
    private readonly fleetInvitations: FleetInvitationPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly outbox: OutboxWriterPort,
    private readonly now: () => Date = () => new Date(),
    private readonly generateId: () => string = randomUUID,
  ) {}

  async execute(input: {
    readonly invitationId: string;
    readonly actor: FleetActorContext;
  }): Promise<void> {
    await this.fleetInvitations.cancel({
      invitationId: input.invitationId,
      actor: input.actor,
    });
    await this.unitOfWork.run((context) =>
      this.outbox.append(
        this.auditFact(input.invitationId, input.actor),
        context,
      ),
    );
  }

  private auditFact(
    invitationId: string,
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
        id: invitationId,
        sequence: 2,
      },
      payload: {
        actor: { type: 'user', id: actor.actorId },
        action: 'agent_management.fleet_invitation.cancelled',
        changes: [{ field: 'invitation_id', after: invitationId }],
      },
      context: { request_id: actor.requestId },
    };
  }
}

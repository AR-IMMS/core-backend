import { randomUUID } from 'node:crypto';
import type { EnrollmentCompletedEvent } from './enrollment-completed.event';
import type {
  AuditFactV2,
  OutboxWriterPort,
  UnitOfWorkPort,
} from '@platform/events';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
} from '@platform/events';
import {
  FleetConflictError,
  FleetNotFoundError,
  FleetProtocolError,
  FleetUnavailableError,
} from '../ports/fleet/fleet-errors';
import { FleetOperationPendingError } from './errors/fleet-operation-pending.error';
import type {
  FleetActorContext,
  FleetInvitationView,
} from '../ports/fleet/fleet.types';
import type { FleetInvitationPort } from '../ports/fleet/fleet-invitation.port';
import type { FleetInstallationPort } from '../ports/fleet/fleet-installation.port';
import type { EnrollmentOperationPort } from './enrollment-operation.port';
import type { BindingProjectionPort } from '../binding/binding-projection.port';
import { matchesBinding } from '../binding/binding.types';
import type { NodeEligibilityPort } from '../ports/node-eligibility.port';
import { FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR } from '../../contracts';

export interface FleetEnrollmentSyncResponse {
  readonly operationId: string;
  readonly invitationId: string;
  readonly nodeId: string;
  readonly status:
    'PENDING' | 'REDEEMED' | 'CANCELLED' | 'EXPIRED' | 'UNKNOWN' | 'BOUND';
  readonly installationId?: string;
  readonly bindingId?: string;
}

export class SynchronizeFleetEnrollmentUseCase {
  constructor(
    private readonly operations: EnrollmentOperationPort,
    private readonly invitations: FleetInvitationPort,
    private readonly installations: FleetInstallationPort,
    private readonly nodes: NodeEligibilityPort,
    private readonly bindings: BindingProjectionPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly outbox: OutboxWriterPort,
    private readonly now: () => Date = () => new Date(),
    private readonly generateId: () => string = randomUUID,
  ) {}

  /** Synchronize only the authenticated immutable event generation. */
  async executeEvent(
    event: EnrollmentCompletedEvent,
  ): Promise<{ outcome: 'BOUND' | 'HISTORICAL' }> {
    const target = event.data;
    const operation = await this.operations.findByInvitationId(
      target.invitation_id,
    );
    if (!operation)
      throw new FleetOperationPendingError(
        target.operation_id,
        'CORE_INVITATION_PENDING',
      );
    if (
      operation.operationId !== target.operation_id ||
      operation.nodeId !== target.node_id ||
      (operation.installationId !== undefined &&
        operation.installationId !== target.installation_id) ||
      (operation.fleetBindingId !== undefined &&
        operation.fleetBindingId !== target.fleet_binding_id)
    ) {
      throw new FleetConflictError('FLEET_EVENT_IDENTITY_MISMATCH');
    }
    if (
      operation.status === 'REVOKED' &&
      operation.installationId === target.installation_id &&
      operation.fleetBindingId === target.fleet_binding_id
    ) {
      return { outcome: 'HISTORICAL' };
    }
    if (
      operation.status === 'BOUND' &&
      operation.installationId === target.installation_id &&
      operation.fleetBindingId === target.fleet_binding_id
    ) {
      const replay = await this.unitOfWork.run(async (context) => {
        const current = await this.operations.findByInvitationId(
          target.invitation_id,
          context,
        );
        if (!current)
          throw new FleetOperationPendingError(
            target.operation_id,
            'CORE_INVITATION_PENDING',
          );
        if (
          current.operationId !== target.operation_id ||
          current.nodeId !== target.node_id ||
          current.installationId !== target.installation_id ||
          current.fleetBindingId !== target.fleet_binding_id
        )
          throw new FleetConflictError('FLEET_EVENT_IDENTITY_MISMATCH');
        const identity = {
          bindingId: `fleet:${target.invitation_id}`,
          invitationId: target.invitation_id,
          installationId: target.installation_id,
          nodeId: target.node_id,
          fleetBindingId: target.fleet_binding_id,
        };
        const binding = await this.bindings.findByBindingId(
          identity.bindingId,
          context,
        );
        if (!binding || !matchesBinding(binding, identity))
          throw new FleetConflictError('FLEET_BINDING_PROJECTION_MISSING');
        if (current.status === 'REVOKED' && binding.status === 'revoked')
          return { outcome: 'HISTORICAL' } as const;
        if (current.status === 'BOUND' && binding.status === 'active')
          return { outcome: 'BOUND' } as const;
        throw new FleetConflictError('FLEET_BINDING_PROJECTION_MISSING');
      });
      return replay;
    }
    const result = await this.execute({
      invitationId: target.invitation_id,
      actor: { actorId: 'fleet-enrollment', requestId: event.event_id },
      event,
    });
    if (result.status !== 'BOUND')
      throw new FleetOperationPendingError(
        target.operation_id,
        'FLEET_EVENT_NOT_BOUND',
      );
    return { outcome: 'BOUND' };
  }

  async execute(input: {
    readonly invitationId: string;
    readonly actor: FleetActorContext;
    readonly event?: EnrollmentCompletedEvent;
  }): Promise<FleetEnrollmentSyncResponse> {
    const operation = await this.operations.findByInvitationId(
      input.invitationId,
    );
    if (!operation) throw new FleetNotFoundError();
    if (
      operation.status === 'CANCELLED' ||
      operation.status === 'EXPIRED' ||
      operation.status === 'REVOKED'
    ) {
      throw new FleetConflictError('FLEET_OPERATION_TERMINAL');
    }

    let invitation: FleetInvitationView | null;
    try {
      invitation = await this.invitations.getByOperation({
        operationId: operation.operationId,
        actor: input.actor,
      });
    } catch (error) {
      if (error instanceof FleetUnavailableError) {
        throw new FleetOperationPendingError(
          operation.operationId,
          'FLEET_SYNC_READ',
        );
      }
      throw error;
    }
    if (!invitation) {
      throw new FleetOperationPendingError(
        operation.operationId,
        'FLEET_SYNC_READ',
      );
    }
    if (
      invitation.operationId !== operation.operationId ||
      invitation.invitationId !== operation.invitationId ||
      invitation.nodeId !== operation.nodeId
    ) {
      throw new FleetProtocolError();
    }

    if (invitation.status === 'PENDING') {
      return this.response(
        operation.operationId,
        invitation,
        invitation.expiresAt && invitation.expiresAt <= this.now()
          ? 'EXPIRED'
          : 'PENDING',
      );
    }
    if (invitation.status === 'CANCELLED' || invitation.status === 'EXPIRED') {
      return this.response(
        operation.operationId,
        invitation,
        invitation.status,
      );
    }
    if (invitation.status === 'UNKNOWN') {
      return this.response(operation.operationId, invitation, 'UNKNOWN');
    }
    if (!invitation.installationId || !invitation.fleetBindingId)
      throw new FleetProtocolError();

    if (
      input.event &&
      (input.event.data.installation_id !== invitation.installationId ||
        input.event.data.fleet_binding_id !== invitation.fleetBindingId ||
        input.event.data.operation_id !== invitation.operationId ||
        input.event.data.node_id !== invitation.nodeId)
    ) {
      throw new FleetConflictError('FLEET_EVENT_IDENTITY_MISMATCH');
    }
    const installation = await this.installations.findById({
      installationId: invitation.installationId,
      actor: input.actor,
    });
    if (!installation || installation.status !== 'ACTIVE') {
      throw new FleetConflictError('FLEET_INSTALLATION_NOT_ACTIVE');
    }
    if (
      installation.nodeId !== operation.nodeId ||
      installation.installationId !== invitation.installationId
    ) {
      throw new FleetProtocolError();
    }
    if (
      !installation.fleetBindingId ||
      installation.fleetBindingId !== invitation.fleetBindingId
    ) {
      throw new FleetConflictError('FLEET_BINDING_GENERATION_MISMATCH');
    }
    const target = {
      bindingId: `fleet:${invitation.invitationId}`,
      invitationId: invitation.invitationId,
      installationId: installation.installationId,
      nodeId: operation.nodeId,
      fleetBindingId: installation.fleetBindingId,
    };
    const node = await this.nodes.getEligibility(operation.nodeId);
    if (!node.exists || !node.active || !node.hasActivePlacement) {
      throw new FleetConflictError('NODE_STATE_CHANGED_DURING_ENROLLMENT');
    }

    await this.markSyncPending(operation.operationId, invitation);
    try {
      await this.unitOfWork.run(async (context) => {
        // The earlier Fleet read is not a cross-database lock. Re-read the
        // local enrollment in the same transaction as the projection writes.
        const current = await this.operations.findByInvitationId(
          target.invitationId,
          context,
        );
        if (
          !current ||
          current.operationId !== operation.operationId ||
          current.nodeId !== target.nodeId ||
          current.installationId !== target.installationId ||
          (current.status !== 'SYNC_PENDING' && current.status !== 'BOUND') ||
          (current.fleetBindingId !== undefined &&
            current.fleetBindingId !== target.fleetBindingId)
        ) {
          throw new FleetConflictError('FLEET_OPERATION_TERMINAL');
        }
        const result = await this.bindings.upsert(
          {
            ...target,
            createdAt: this.now(),
          },
          context,
        );
        if (result === 'REVOKED' || result === 'CONFLICT') {
          throw new FleetConflictError(
            result === 'REVOKED'
              ? 'FLEET_BINDING_ALREADY_REVOKED'
              : 'NODE_OR_INSTALLATION_ALREADY_BOUND',
          );
        }
        if (current.status === 'BOUND' && result === 'CREATED') {
          throw new FleetConflictError('FLEET_BINDING_PROJECTION_MISSING');
        }
        await this.operations.markBound(
          {
            operationId: operation.operationId,
            target,
            updatedAt: this.now(),
          },
          context,
        );
        if (result === 'CREATED') {
          await this.outbox.append(
            this.auditFact(
              input.actor,
              operation.nodeId,
              invitation,
              installation.installationId,
              input.event !== undefined,
            ),
            context,
          );
        }
      });
    } catch (error) {
      if (error instanceof FleetConflictError) throw error;
      throw new FleetOperationPendingError(
        operation.operationId,
        'CORE_BINDING_SYNC',
      );
    }
    return this.response(
      operation.operationId,
      invitation,
      'BOUND',
      installation.installationId,
    );
  }

  private async markSyncPending(
    operationId: string,
    invitation: FleetInvitationView,
  ): Promise<void> {
    try {
      await this.unitOfWork.run((context) =>
        this.operations.recordInvitation(
          {
            operationId,
            invitationId: invitation.invitationId,
            status: 'REDEEMED',
            installationId: invitation.installationId,
            expiresAt: invitation.expiresAt,
            updatedAt: this.now(),
          },
          context,
        ),
      );
    } catch (error) {
      if (error instanceof FleetConflictError) throw error;
      throw new FleetOperationPendingError(operationId, 'SYNC_PENDING_RECORD');
    }
  }

  private response(
    operationId: string,
    invitation: FleetInvitationView,
    status: FleetEnrollmentSyncResponse['status'],
    installationId?: string,
  ): FleetEnrollmentSyncResponse {
    return {
      operationId,
      invitationId: invitation.invitationId,
      nodeId: invitation.nodeId,
      status,
      ...(installationId ? { installationId } : {}),
      ...(status === 'BOUND'
        ? { bindingId: `fleet:${invitation.invitationId}` }
        : {}),
    };
  }

  private auditFact(
    actor: FleetActorContext,
    nodeId: string,
    invitation: FleetInvitationView,
    installationId: string,
    systemActor = false,
  ): AuditFactV2 {
    return {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.producer,
      occurred_at: this.now().toISOString(),
      resource: {
        type: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.resourceType,
        id: `fleet:${invitation.invitationId}`,
        sequence: 1,
      },
      payload: {
        actor: { type: systemActor ? 'service' : 'user', id: actor.actorId },
        action: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.actions[0],
        changes: [
          { field: 'node_id', after: nodeId },
          { field: 'invitation_id', after: invitation.invitationId },
          {
            field: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.agentIdField,
            after: installationId,
          },
        ],
      },
      context: {
        request_id: actor.requestId,
      },
    };
  }
}

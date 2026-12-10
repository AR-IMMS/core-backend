import { createHash } from 'node:crypto';
import type {
  AuditFactV2,
  OutboxWriterPort,
  UnitOfWorkPort,
} from '@platform/events';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
} from '@platform/events';
import { isValidBindingIdentity } from '../binding/binding.types';
import type { BindingProjectionPort } from '../binding/binding-projection.port';
import type { EnrollmentOperationPort } from '../enrollment/enrollment-operation.port';
import { FleetConflictError } from '../ports/fleet/fleet-errors';
import type {
  FinalizeUnlinkInput,
  FinalizeUnlinkResult,
} from './agent-unlink.types';
import { classifyUnlinkTarget } from './unlink-target';
import type { AssetAgentProjectionCommands } from '@modules/asset-topology/contracts';
import { FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR } from '../../contracts';

/** Commit Core business state only after the internal caller confirms technical unlink. */
export class FinalizeAgentUnlinkUseCase {
  constructor(
    private readonly bindings: BindingProjectionPort,
    private readonly operations: EnrollmentOperationPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly outbox: OutboxWriterPort,
    private readonly assetAgentProjection?: AssetAgentProjectionCommands,
  ) {}

  execute(input: FinalizeUnlinkInput): Promise<FinalizeUnlinkResult> {
    const { prepared, occurredAt } = input;
    const { target, operationId, enrollmentOperationId } = prepared;
    if (
      !operationId.trim() ||
      operationId.trim() !== operationId ||
      !isValidBindingIdentity(target) ||
      !Number.isFinite(occurredAt.getTime())
    ) {
      throw new FleetConflictError('FLEET_UNLINK_INVALID_TARGET');
    }
    return this.unitOfWork.run(async (context) => {
      const binding = await this.bindings.findByBindingId(
        target.bindingId,
        context,
      );
      const enrollment = await this.operations.findByInvitationId(
        target.invitationId,
        context,
      );
      if (!binding || !enrollment)
        throw new FleetConflictError('FLEET_UNLINK_TARGET_MISSING');
      if (classifyUnlinkTarget(binding, enrollment, prepared) === 'FINALIZED') {
        // Both records are written with the audit fact in one transaction.
        // No new event or timestamp is produced on replay.
        if (!binding.revokedAt)
          throw new FleetConflictError('FLEET_UNLINK_STATE_CONFLICT');
        if (this.assetAgentProjection) {
          await this.assetAgentProjection.clearActiveAgent(
            {
              assetId: target.nodeId,
              agentId: target.installationId,
              bindingGeneration: target.fleetBindingId,
            },
            context,
          );
        }
        return {
          bindingId: target.bindingId,
          operationId,
          outcome: 'REVOKED',
          revokedAt: binding.revokedAt,
        };
      }
      const result = await this.bindings.revoke(
        { target, operationId, revokedAt: occurredAt },
        context,
      );
      if (result !== 'REVOKED')
        throw new FleetConflictError('FLEET_UNLINK_STATE_CONFLICT');
      await this.operations.markRevoked(
        {
          enrollmentOperationId,
          target,
          revocationOperationId: operationId,
          revokedAt: occurredAt,
        },
        context,
      );
      if (this.assetAgentProjection) {
        await this.assetAgentProjection.clearActiveAgent(
          {
            assetId: target.nodeId,
            agentId: target.installationId,
            bindingGeneration: target.fleetBindingId,
          },
          context,
        );
      }
      await this.outbox.append(this.auditFact(input), context);
      return {
        bindingId: target.bindingId,
        operationId,
        outcome: 'REVOKED',
        revokedAt: occurredAt,
      };
    });
  }

  private auditFact(input: FinalizeUnlinkInput): AuditFactV2 {
    const { target, operationId } = input.prepared;
    const eventId = createHash('sha256')
      .update(
        JSON.stringify([
          'agent-management.unlink.v1',
          target.bindingId,
          operationId,
        ]),
      )
      .digest('hex');
    return {
      event_id: eventId,
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.producer,
      occurred_at: input.occurredAt.toISOString(),
      resource: {
        type: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.resourceType,
        id: target.bindingId,
        sequence: 2,
      },
      payload: {
        actor: { type: 'user', id: input.actor.actorId },
        action: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.actions[1],
        changes: [
          { field: 'status', before: 'active', after: 'revoked' },
          { field: 'node_id', after: target.nodeId },
          {
            field: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.agentIdField,
            after: target.installationId,
          },
          { field: 'invitation_id', after: target.invitationId },
          { field: 'revocation_operation_id', after: operationId },
        ],
      },
      context: { request_id: input.actor.requestId },
    };
  }
}

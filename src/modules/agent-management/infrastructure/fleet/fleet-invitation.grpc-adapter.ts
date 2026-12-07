import {
  type CancelInvitationResponse,
  type CreateInvitationResponse,
  type GetEnrollmentOperationResponse,
} from '@/generated/arimms/fleet/v1/fleet';
import {
  FleetNotFoundError,
  FleetProtocolError,
} from '../../application/ports/fleet/fleet-errors';
import type { FleetInvitationPort } from '../../application/ports/fleet/fleet-invitation.port';
import type {
  FleetActorContext,
  FleetInvitationView,
} from '../../application/ports/fleet/fleet.types';
import { FleetGrpcClient } from './fleet-grpc-client';
import {
  assertBoundedId,
  assertCanonicalUuid,
  assertNonEmptyString,
  assertUuidV4,
  assertValidDate,
  mapOperationStatus,
} from './fleet-grpc-validation';

export class FleetInvitationGrpcAdapter implements FleetInvitationPort {
  constructor(private readonly client: FleetGrpcClient) {}

  async create(input: {
    readonly nodeId: string;
    readonly operationId: string;
    readonly idempotencyKey: string;
    readonly requestedTtlSeconds: number;
    readonly targetAgentId?: string;
    readonly actor: FleetActorContext;
  }): Promise<FleetInvitationView> {
    const res = await this.client.invoke<CreateInvitationResponse>(
      (stub, metadata, options, cb) =>
        stub.createInvitation(
          {
            operationId: input.operationId,
            nodeId: input.nodeId,
            actorId: input.actor.actorId,
            idempotencyKey: input.idempotencyKey,
            requestedTtlSeconds: input.requestedTtlSeconds,
            ...(input.targetAgentId !== undefined
              ? { targetAgentId: input.targetAgentId }
              : {}),
          },
          metadata,
          options,
          cb,
        ),
      { actor: input.actor, readOnly: false, retryable: true },
    );

    const status = mapOperationStatus(res.status);
    const invitationToken = assertNonEmptyString(res.invitationToken);
    const expiresAt = assertValidDate(res.expiresAt);
    const operationId = assertBoundedId(res.operationId);
    const invitationId = assertBoundedId(res.invitationId);
    const nodeId = assertBoundedId(res.nodeId);
    if (
      status !== 'PENDING' ||
      operationId !== input.operationId ||
      nodeId !== input.nodeId
    ) {
      throw new FleetProtocolError();
    }
    return {
      invitationId,
      operationId,
      nodeId,
      status,
      expiresAt,
      invitationToken,
    };
  }

  async getByOperation(input: {
    readonly operationId: string;
    readonly actor: FleetActorContext;
  }): Promise<FleetInvitationView | null> {
    try {
      const res = await this.client.invoke<GetEnrollmentOperationResponse>(
        (stub, metadata, options, cb) =>
          stub.getEnrollmentOperation(
            { operationId: input.operationId },
            metadata,
            options,
            cb,
          ),
        { actor: input.actor, readOnly: true, retryable: true },
      );
      const op = res.operation;
      if (!op) {
        throw new FleetProtocolError();
      }
      const operationId = assertBoundedId(op.operationId);
      const invitationId = assertBoundedId(op.invitationId);
      const nodeId = assertBoundedId(op.nodeId);
      if (operationId !== input.operationId) {
        throw new FleetProtocolError();
      }
      const status = mapOperationStatus(op.status);
      if (status === 'REDEEMED') {
        const installationId = assertCanonicalUuid(op.agentId);
        const fleetBindingId = assertUuidV4(op.enrollmentId);
        return {
          invitationId,
          operationId,
          nodeId,
          status,
          installationId,
          fleetBindingId,
        };
      }
      if (op.agentId !== undefined || op.enrollmentId !== undefined) {
        throw new FleetProtocolError();
      }
      return { invitationId, operationId, nodeId, status };
    } catch (error) {
      if (error instanceof FleetNotFoundError) return null;
      throw error;
    }
  }

  async cancel(input: {
    readonly invitationId: string;
    readonly operationId: string;
    readonly actor: FleetActorContext;
  }): Promise<void> {
    await this.client.invoke<CancelInvitationResponse>(
      (stub, metadata, options, cb) =>
        stub.cancelInvitation(
          {
            invitationId: input.invitationId,
            operationId: input.operationId,
          },
          metadata,
          options,
          cb,
        ),
      { actor: input.actor, readOnly: false, retryable: true },
    );
  }
}

import {
  EnrollmentOperationStatus,
  type CancelInvitationResponse,
  type CreateInvitationResponse,
  type ListInvitationsResponse,
} from '@/generated/arimms/fleet/v1/fleet';
import { FleetProtocolError } from '../../application/ports/fleet/fleet-errors';
import type { FleetInvitationPort } from '../../application/ports/fleet/fleet-invitation.port';
import type {
  FleetActorContext,
  FleetInvitationListItem,
  FleetInvitationView,
} from '../../application/ports/fleet/fleet.types';
import type {
  InvitationListQuery,
  Page,
} from '../../application/queries/fleet-read.port';
import { FleetGrpcClient } from './fleet-grpc-client';
import {
  assertBoundedId,
  assertNonEmptyString,
  assertValidDate,
  mapInvitationSummary,
  mapOperationStatus,
} from './fleet-grpc-validation';

export class FleetInvitationGrpcAdapter implements FleetInvitationPort {
  constructor(private readonly client: FleetGrpcClient) {}

  async create(input: {
    readonly nodeId: string;
    readonly idempotencyKey: string;
    readonly requestedTtlSeconds: number;
    readonly targetAgentId?: string;
    readonly actor: FleetActorContext;
  }): Promise<FleetInvitationView> {
    const res = await this.client.invoke<CreateInvitationResponse>(
      (stub, metadata, options, cb) =>
        stub.createInvitation(
          {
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
    const invitationId = assertBoundedId(res.invitationId);
    const nodeId = assertBoundedId(res.nodeId);
    if (status !== 'PENDING' || nodeId !== input.nodeId) {
      throw new FleetProtocolError();
    }
    return {
      invitationId,
      nodeId,
      status,
      expiresAt,
      invitationToken,
    };
  }

  async cancel(input: {
    readonly invitationId: string;
    readonly actor: FleetActorContext;
  }): Promise<void> {
    await this.client.invoke<CancelInvitationResponse>(
      (stub, metadata, options, cb) =>
        stub.cancelInvitation(
          {
            invitationId: input.invitationId,
          },
          metadata,
          options,
          cb,
        ),
      { actor: input.actor, readOnly: false, retryable: true },
    );
  }

  async list(
    query: InvitationListQuery,
    actor: FleetActorContext,
  ): Promise<Page<FleetInvitationListItem>> {
    const statusMap: Record<
      NonNullable<InvitationListQuery['status']>,
      EnrollmentOperationStatus
    > = {
      PENDING: EnrollmentOperationStatus.ENROLLMENT_OPERATION_STATUS_PENDING,
      REDEEMED: EnrollmentOperationStatus.ENROLLMENT_OPERATION_STATUS_EXCHANGED,
      CANCELLED:
        EnrollmentOperationStatus.ENROLLMENT_OPERATION_STATUS_CANCELLED,
      EXPIRED: EnrollmentOperationStatus.ENROLLMENT_OPERATION_STATUS_EXPIRED,
    };
    const res = await this.client.invoke<ListInvitationsResponse>(
      (stub, metadata, options, cb) =>
        stub.listInvitations(
          {
            ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
            limit: query.limit,
            ...(query.nodeId !== undefined ? { nodeId: query.nodeId } : {}),
            ...(query.status !== undefined
              ? { status: statusMap[query.status] }
              : {}),
            ...(query.targetAgentId !== undefined
              ? { targetAgentId: query.targetAgentId }
              : {}),
          },
          metadata,
          options,
          cb,
        ),
      { actor, readOnly: true, retryable: true },
    );

    if (res.items.length > query.limit) {
      throw new FleetProtocolError();
    }
    const items = res.items.map((item) => mapInvitationSummary(item));
    if (res.nextCursor !== undefined) {
      const nextCursor = assertBoundedId(res.nextCursor);
      if (
        items.length === 0 ||
        nextCursor !== items[items.length - 1].invitationId
      ) {
        throw new FleetProtocolError();
      }
      return { items, nextCursor };
    }
    return { items, nextCursor: null };
  }
}

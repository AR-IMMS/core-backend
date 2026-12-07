import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import type { UnitOfWorkContext } from '@platform/events';
import {
  FleetConflictError,
  FleetUnavailableError,
} from '../../application/ports/fleet/fleet-errors';
import type {
  EnrollmentOperation,
  EnrollmentOperationPort,
  EnrollmentOperationStatus,
  MarkBoundInput,
  MarkEnrollmentRevokedInput,
} from '../../application/enrollment/enrollment-operation.port';
import { isValidBindingIdentity } from '../../application/binding/binding.types';
import type { FleetInvitationState } from '../../application/ports/fleet/fleet.types';
import { fleetMongoCollection } from './fleet-mongo.types';

@Injectable()
export class MongoFleetEnrollmentOperationStore implements EnrollmentOperationPort {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  async findByIdempotencyHash(
    idempotencyHash: string,
  ): Promise<EnrollmentOperation | null> {
    const document = await fleetMongoCollection(
      this.connection,
      'agent_management_fleet_operations',
    ).findOne({ idempotencyHash });
    return document ? parseOperation(document) : null;
  }

  async findByInvitationId(
    invitationId: string,
    context?: UnitOfWorkContext,
  ): Promise<EnrollmentOperation | null> {
    const document = await fleetMongoCollection(
      this.connection,
      'agent_management_fleet_operations',
    ).findOne({ invitationId }, context ? { session: context } : undefined);
    return document ? parseOperation(document) : null;
  }

  async begin(input: {
    readonly operationId: string;
    readonly idempotencyHash: string;
    readonly fingerprint: string;
    readonly actorId: string;
    readonly nodeId: string;
    readonly targetAgentId?: string;
    readonly createdAt: Date;
  }): Promise<{
    readonly created: boolean;
    readonly operation: EnrollmentOperation;
  }> {
    const operations = fleetMongoCollection(
      this.connection,
      'agent_management_fleet_operations',
    );
    try {
      await operations.insertOne({
        ...input,
        status: 'REQUEST_PENDING',
        updatedAt: input.createdAt,
      });
      return {
        created: true,
        operation: {
          ...input,
          status: 'REQUEST_PENDING',
        },
      };
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw new FleetUnavailableError(false);
      const existing = await operations.findOne({
        idempotencyHash: input.idempotencyHash,
      });
      if (!existing) throw new FleetUnavailableError(false);
      return { created: false, operation: parseOperation(existing) };
    }
  }

  async recordInvitation(
    input: {
      readonly operationId: string;
      readonly invitationId: string;
      readonly status: FleetInvitationState;
      readonly installationId?: string;
      readonly expiresAt?: Date;
      readonly updatedAt: Date;
    },
    context: UnitOfWorkContext,
  ): Promise<boolean> {
    const session = context;
    const operations = fleetMongoCollection(
      this.connection,
      'agent_management_fleet_operations',
    );
    const terminalStatuses = ['BOUND', 'CANCELLED', 'EXPIRED', 'REVOKED'];
    const firstWrite = await operations.updateOne(
      {
        operationId: input.operationId,
        invitationId: { $exists: false },
        status: 'REQUEST_PENDING',
      },
      { $set: invitationFields(input) },
      { session },
    );
    if (firstWrite.matchedCount === 1) return true;

    const current = await operations.findOne(
      { operationId: input.operationId },
      { session },
    );
    if (!current) throw new FleetUnavailableError(true);
    if (current['invitationId'] !== input.invitationId) {
      throw new FleetConflictError('FLEET_OPERATION_INVITATION_MISMATCH');
    }

    if (terminalStatuses.includes(String(current['status']))) return false;
    if (
      current['status'] !== 'REQUEST_PENDING' &&
      current['status'] !== 'INVITATION_ISSUED' &&
      current['status'] !== 'SYNC_PENDING'
    ) {
      throw new FleetConflictError('FLEET_OPERATION_TERMINAL');
    }
    if (
      current['installationId'] !== undefined &&
      input.installationId !== undefined &&
      current['installationId'] !== input.installationId
    ) {
      throw new FleetConflictError('FLEET_OPERATION_INSTALLATION_MISMATCH');
    }
    // A stale invitation read cannot regress a redeemed enrollment.
    if (current['status'] === 'SYNC_PENDING' && input.status !== 'REDEEMED')
      return false;
    const replayUpdate = await operations.updateOne(
      {
        operationId: input.operationId,
        invitationId: input.invitationId,
        status: current['status'],
      },
      { $set: invitationFields(input) },
      { session },
    );
    if (replayUpdate.matchedCount !== 1) {
      const latest = await operations.findOne(
        { operationId: input.operationId },
        { session },
      );
      if (!latest || !terminalStatuses.includes(String(latest['status']))) {
        throw new FleetUnavailableError(true);
      }
    }
    return false;
  }

  /** Bind only the verified invitation and installation generation. */
  async markBound(
    input: MarkBoundInput,
    context: UnitOfWorkContext,
  ): Promise<void> {
    const { target } = input;
    if (!isValidBindingIdentity(target))
      throw new FleetConflictError('FLEET_BINDING_GENERATION_UNKNOWN');
    const operations = fleetMongoCollection(
      this.connection,
      'agent_management_fleet_operations',
    );
    const identity = {
      operationId: input.operationId,
      invitationId: target.invitationId,
      installationId: target.installationId,
      nodeId: target.nodeId,
    };
    const current = await operations.findOne(identity, { session: context });
    if (
      current?.['status'] === 'BOUND' &&
      current['fleetBindingId'] === target.fleetBindingId &&
      current['revocationOperationId'] === undefined &&
      current['revokedAt'] === undefined
    )
      return;
    const updated = await operations.updateOne(
      {
        ...identity,
        status: { $in: ['SYNC_PENDING', 'BOUND'] },
        revocationOperationId: { $exists: false },
        revokedAt: { $exists: false },
        $or: [
          { fleetBindingId: target.fleetBindingId },
          { fleetBindingId: { $exists: false } },
        ],
      },
      {
        $set: {
          status: 'BOUND',
          fleetBindingId: target.fleetBindingId,
          updatedAt: input.updatedAt,
        },
      },
      { session: context },
    );
    if (updated.matchedCount !== 1)
      throw new FleetConflictError('FLEET_OPERATION_TERMINAL');
  }

  /** End one bound enrollment; an exact replay is read-only. */
  async markRevoked(
    input: MarkEnrollmentRevokedInput,
    context: UnitOfWorkContext,
  ): Promise<void> {
    const { target } = input;
    if (!isValidBindingIdentity(target))
      throw new FleetConflictError('FLEET_BINDING_GENERATION_UNKNOWN');
    const identity = {
      operationId: input.enrollmentOperationId,
      invitationId: target.invitationId,
      installationId: target.installationId,
      nodeId: target.nodeId,
      fleetBindingId: target.fleetBindingId,
    };
    const operations = fleetMongoCollection(
      this.connection,
      'agent_management_fleet_operations',
    );
    const current = await operations.findOne(identity, { session: context });
    if (
      current?.['status'] === 'REVOKED' &&
      current['revocationOperationId'] === input.revocationOperationId &&
      current['revokedAt'] instanceof Date
    )
      return;
    if (current?.['status'] !== 'BOUND')
      throw new FleetConflictError('FLEET_OPERATION_TERMINAL');
    const updated = await operations.updateOne(
      {
        ...identity,
        status: 'BOUND',
        revokedAt: { $exists: false },
        revocationOperationId: { $exists: false },
      },
      {
        $set: {
          status: 'REVOKED',
          revocationOperationId: input.revocationOperationId,
          revokedAt: input.revokedAt,
          updatedAt: input.revokedAt,
        },
      },
      { session: context },
    );
    if (updated.matchedCount !== 1)
      throw new FleetConflictError('FLEET_OPERATION_TERMINAL');
  }
}

function invitationFields(input: {
  readonly invitationId: string;
  readonly status: FleetInvitationState;
  readonly installationId?: string;
  readonly expiresAt?: Date;
  readonly updatedAt: Date;
}): Record<string, unknown> {
  const status = mapStatus(input.status);
  return {
    invitationId: input.invitationId,
    ...(status ? { status } : {}),
    ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
    updatedAt: input.updatedAt,
    ...(input.installationId ? { installationId: input.installationId } : {}),
  };
}

function mapStatus(
  status: FleetInvitationState,
): EnrollmentOperationStatus | undefined {
  switch (status) {
    case 'PENDING':
      return 'INVITATION_ISSUED';
    case 'REDEEMED':
      return 'SYNC_PENDING';
    case 'CANCELLED':
      return 'CANCELLED';
    case 'EXPIRED':
      return 'EXPIRED';
    case 'UNKNOWN':
      return undefined;
  }
}

function parseOperation(
  document: Record<string, unknown>,
): EnrollmentOperation {
  const statuses: readonly EnrollmentOperationStatus[] = [
    'REQUEST_PENDING',
    'INVITATION_ISSUED',
    'SYNC_PENDING',
    'BOUND',
    'CANCELLED',
    'EXPIRED',
    'REVOKED',
  ];
  if (
    typeof document['operationId'] !== 'string' ||
    typeof document['idempotencyHash'] !== 'string' ||
    typeof document['fingerprint'] !== 'string' ||
    typeof document['actorId'] !== 'string' ||
    typeof document['nodeId'] !== 'string' ||
    typeof document['status'] !== 'string' ||
    !statuses.includes(document['status'] as EnrollmentOperationStatus)
  ) {
    throw new FleetUnavailableError(false);
  }
  if (
    document['targetAgentId'] !== undefined &&
    typeof document['targetAgentId'] !== 'string'
  ) {
    throw new FleetUnavailableError(false);
  }
  if (
    document['invitationId'] !== undefined &&
    typeof document['invitationId'] !== 'string'
  ) {
    throw new FleetUnavailableError(false);
  }
  if (
    document['installationId'] !== undefined &&
    typeof document['installationId'] !== 'string'
  ) {
    throw new FleetUnavailableError(false);
  }
  if (
    document['expiresAt'] !== undefined &&
    !(document['expiresAt'] instanceof Date)
  ) {
    throw new FleetUnavailableError(false);
  }
  const { fleetBindingId, revokedAt, revocationOperationId } = document;
  if (
    (fleetBindingId !== undefined && typeof fleetBindingId !== 'string') ||
    (revokedAt !== undefined && !(revokedAt instanceof Date)) ||
    (revocationOperationId !== undefined &&
      typeof revocationOperationId !== 'string')
  ) {
    throw new FleetUnavailableError(false);
  }
  return {
    ...(fleetBindingId !== undefined ? { fleetBindingId } : {}),
    ...(revokedAt !== undefined ? { revokedAt } : {}),
    ...(revocationOperationId !== undefined ? { revocationOperationId } : {}),
    operationId: document['operationId'],
    idempotencyHash: document['idempotencyHash'],
    fingerprint: document['fingerprint'],
    actorId: document['actorId'],
    nodeId: document['nodeId'],
    ...(typeof document['targetAgentId'] === 'string'
      ? { targetAgentId: document['targetAgentId'] }
      : {}),
    status: document['status'] as EnrollmentOperationStatus,
    ...(typeof document['invitationId'] === 'string'
      ? { invitationId: document['invitationId'] }
      : {}),
    ...(typeof document['installationId'] === 'string'
      ? { installationId: document['installationId'] }
      : {}),
    ...(document['expiresAt'] instanceof Date
      ? { expiresAt: document['expiresAt'] }
      : {}),
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 11000
  );
}

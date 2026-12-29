import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import type { UnitOfWorkContext } from '@platform/events';
import type {
  BindingProjectionPort,
  BindingProjectionResult,
} from '../../application/binding/binding-projection.port';
import type {
  AgentBinding,
  BindingIdentity,
  BindingRevocationResult,
  RevokeBindingInput,
} from '../../application/binding/binding.types';
import {
  isValidBindingIdentity,
  matchesBinding,
} from '../../application/binding/binding.types';
import { FleetConflictError } from '../../application/ports/fleet/fleet-errors';
import { fleetMongoCollection } from './fleet-mongo.types';

@Injectable()
export class MongoFleetBindingProjectionStore implements BindingProjectionPort {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  /** Legacy or mismatched generations must not authorize lifecycle changes. */
  async matchesActiveForNode(
    nodeId: string,
    snapshot: {
      readonly installationId: string;
      readonly bindingId: string;
    } | null,
    context: UnitOfWorkContext,
  ): Promise<boolean> {
    const document = await fleetMongoCollection(
      this.connection,
      'agent_management_fleet_bindings',
    ).findOne({ nodeId, status: 'active' }, { session: context });
    if (!document) return snapshot === null;
    if (!snapshot) return false;
    const binding = parseBinding(document);
    return (
      binding.installationId === snapshot.installationId &&
      binding.fleetBindingId === snapshot.bindingId
    );
  }

  async hasActiveForNode(
    nodeId: string,
    context?: UnitOfWorkContext,
  ): Promise<boolean> {
    const session = context;
    return (
      (await fleetMongoCollection(
        this.connection,
        'agent_management_fleet_bindings',
      ).countDocuments(
        { nodeId, status: 'active' },
        session ? { session } : undefined,
      )) > 0
    );
  }

  async findActiveForNode(
    nodeId: string,
    context?: UnitOfWorkContext,
  ): Promise<(AgentBinding & { readonly source: 'fleet' | 'legacy' }) | null> {
    const document = await fleetMongoCollection(
      this.connection,
      'agent_management_fleet_bindings',
    ).findOne(
      { nodeId, status: 'active' },
      context ? { session: context } : undefined,
    );
    if (!document) return null;
    const binding = parseBinding(document);
    const source = document['source'] === 'legacy' ? 'legacy' : 'fleet';
    return { ...binding, source };
  }

  async findActiveByAgentId(
    agentId: string,
    enrollmentId?: string,
    context?: UnitOfWorkContext,
  ): Promise<AgentBinding | null> {
    const bindings = fleetMongoCollection(
      this.connection,
      'agent_management_fleet_bindings',
    );
    const filter: Record<string, unknown> = {
      installationId: agentId,
      status: 'active',
    };
    if (enrollmentId) {
      filter['fleetBindingId'] = enrollmentId;
    }
    const document = await bindings.findOne(
      filter,
      context ? { session: context } : undefined,
    );
    if (!document) return null;
    return parseBinding(document);
  }

  async upsert(
    input: BindingIdentity & { readonly createdAt: Date },
    context: UnitOfWorkContext,
  ): Promise<BindingProjectionResult> {
    if (!isValidBindingIdentity(input)) return 'CONFLICT';
    const session = context;
    const bindings = fleetMongoCollection(
      this.connection,
      'agent_management_fleet_bindings',
    );
    const existing = await bindings.findOne(
      { invitationId: input.invitationId },
      { session },
    );
    if (existing) {
      if (
        existing['bindingId'] !== input.bindingId ||
        existing['installationId'] !== input.installationId ||
        existing['nodeId'] !== input.nodeId
      ) {
        return 'CONFLICT';
      }
      if (existing['status'] === 'revoked') return 'REVOKED';
      if (
        existing['status'] !== 'active' ||
        existing['revokedAt'] !== undefined ||
        existing['revocationOperationId'] !== undefined
      )
        return 'CONFLICT';
      if (existing['fleetBindingId'] === undefined) {
        // Caller must have verified invitation and active generation against Fleet.
        const updated = await bindings.updateOne(
          {
            bindingId: input.bindingId,
            status: 'active',
            fleetBindingId: { $exists: false },
          },
          { $set: { fleetBindingId: input.fleetBindingId } },
          { session },
        );
        return updated.matchedCount === 1 ? 'EXISTS' : 'CONFLICT';
      }
      return existing['fleetBindingId'] === input.fleetBindingId
        ? 'EXISTS'
        : 'CONFLICT';
    }

    const duplicate = await bindings.findOne(
      {
        status: 'active',
        $or: [
          { nodeId: input.nodeId },
          { installationId: input.installationId },
        ],
      },
      { session, projection: { bindingId: 1 } },
    );
    if (duplicate) return 'CONFLICT';

    // A duplicate-key error aborts a Mongo transaction. Let the caller retry
    // the entire unit of work rather than querying an aborted session.
    await bindings.insertOne(
      { ...input, status: 'active', source: 'fleet' },
      { session },
    );
    return 'CREATED';
  }

  /** Read one exact historical or active projection inside the unit of work. */
  async findByBindingId(
    bindingId: string,
    context: UnitOfWorkContext,
  ): Promise<AgentBinding | null> {
    const document = await fleetMongoCollection(
      this.connection,
      'agent_management_fleet_bindings',
    ).findOne({ bindingId }, { session: context });
    return document ? parseBinding(document) : null;
  }

  /** Revoke only the prepared generation; canonical replay never writes again. */
  async revoke(
    input: RevokeBindingInput,
    context: UnitOfWorkContext,
  ): Promise<BindingRevocationResult> {
    const current = await this.findByBindingId(input.target.bindingId, context);
    if (!current) return 'NOT_FOUND';
    if (!matchesBinding(current, input.target)) return 'CONFLICT';
    if (current.status === 'revoked') {
      return current.revocationOperationId === input.operationId &&
        current.revokedAt
        ? 'ALREADY_REVOKED'
        : 'CONFLICT';
    }
    const result = await fleetMongoCollection(
      this.connection,
      'agent_management_fleet_bindings',
    ).updateOne(
      {
        ...input.target,
        status: 'active',
        revokedAt: { $exists: false },
        revocationOperationId: { $exists: false },
      },
      {
        $set: {
          status: 'revoked',
          revokedAt: input.revokedAt,
          revocationOperationId: input.operationId,
        },
      },
      { session: context },
    );
    return result.matchedCount === 1 ? 'REVOKED' : 'CONFLICT';
  }

  async revokeActive(
    input: { readonly bindingId: string; readonly revokedAt: Date },
    context: UnitOfWorkContext,
  ): Promise<'REVOKED' | 'ALREADY_REVOKED' | 'NOT_FOUND'> {
    const current = await this.findByBindingId(input.bindingId, context);
    if (!current) return 'NOT_FOUND';
    if (current.status === 'revoked') return 'ALREADY_REVOKED';
    const result = await fleetMongoCollection(
      this.connection,
      'agent_management_fleet_bindings',
    ).updateOne(
      {
        bindingId: input.bindingId,
        status: 'active',
        revokedAt: { $exists: false },
      },
      {
        $set: {
          status: 'revoked',
          revokedAt: input.revokedAt,
        },
      },
      { session: context },
    );
    return result.matchedCount === 1 ? 'REVOKED' : 'ALREADY_REVOKED';
  }
}

export function parseBinding(document: Record<string, unknown>): AgentBinding {
  const {
    bindingId,
    invitationId,
    installationId,
    nodeId,
    fleetBindingId,
    status,
    createdAt,
    revokedAt,
    revocationOperationId,
  } = document;
  if (
    typeof bindingId !== 'string' ||
    typeof invitationId !== 'string' ||
    typeof installationId !== 'string' ||
    typeof nodeId !== 'string' ||
    (fleetBindingId !== undefined && typeof fleetBindingId !== 'string') ||
    (status !== 'active' && status !== 'revoked') ||
    !(createdAt instanceof Date) ||
    (revokedAt !== undefined && !(revokedAt instanceof Date)) ||
    (revocationOperationId !== undefined &&
      typeof revocationOperationId !== 'string')
  ) {
    throw new FleetConflictError('FLEET_BINDING_INVALID');
  }
  return {
    bindingId,
    invitationId,
    installationId,
    nodeId,
    fleetBindingId,
    status,
    createdAt,
    revokedAt,
    revocationOperationId,
  };
}

import { Types, type ClientSession, type Model } from 'mongoose';
import type { UnitOfWorkContext } from '@platform/events';
import type {
  IdentityMappingDirectory,
  IdentityMappingReadPort,
} from '../../application/identity-mapping-read.port';
import type {
  IdentityMappingSyncPort,
  RevokeMappingInput,
  UpsertActiveMappingInput,
  UpsertActiveMappingResult,
} from '../../application/identity-mapping-sync.port';
import { MappingProvisioningError } from '../../application/provision-identity-mapping';
import {
  IdentityMappingError,
  validateCoreUserId,
  validateIdentityMapping,
  validateMappingScope,
  type IdentityMapping,
  type MappingScope,
} from '../../domain/identity-mapping';
/** Scoped reads and transactional lifecycle sync for Ticket identity mappings. */
export class MongoIdentityMappingStore
  implements
    IdentityMappingReadPort,
    IdentityMappingDirectory,
    IdentityMappingSyncPort
{
  private readonly scope: MappingScope;
  constructor(
    private readonly model: Model<IdentityMapping>,
    scope: MappingScope,
  ) {
    validateMappingScope(scope);
    this.scope = Object.freeze({ ...scope });
  }
  async listCandidates(after: string | undefined, limit: number) {
    try {
      const records = await this.model
        .find({
          instanceKey: this.scope.instanceKey,
          approvedGroupId: this.scope.approvedGroupId,
          status: 'ACTIVE',
          ...(after === undefined
            ? {}
            : { _id: { $gt: new Types.ObjectId(after) } }),
        })
        .sort({ _id: 1 })
        .select('coreUserId')
        .limit(limit)
        .lean()
        .exec();
      return records.map((row) => {
        validateCoreUserId(row.coreUserId);
        return { id: row.coreUserId, cursor: row._id.toHexString() };
      });
    } catch {
      throw new IdentityMappingError('MAPPING_UNAVAILABLE');
    }
  }
  async findActiveMappingsByExternalIds(ids: readonly number[]) {
    if (!ids.length) return [];
    const rows = await this.model
      .find({
        instanceKey: this.scope.instanceKey,
        approvedGroupId: this.scope.approvedGroupId,
        status: 'ACTIVE',
        zammadUserId: { $in: [...ids] },
      })
      .lean()
      .exec();
    return rows.map((row) => validateIdentityMapping(row));
  }
  async findActiveMappingByExternalId(
    zammadUserId: number,
  ): Promise<IdentityMapping | null> {
    if (!Number.isSafeInteger(zammadUserId) || zammadUserId <= 0)
      throw new IdentityMappingError('INVALID_MAPPING');
    try {
      const rows = await this.model
        .find({ instanceKey: this.scope.instanceKey, zammadUserId })
        .limit(2)
        .lean()
        .exec();
      if (!rows.length) return null;
      if (rows.length !== 1)
        throw new IdentityMappingError('MAPPING_INTEGRITY');
      const row = validateIdentityMapping(rows[0]);
      const checked = await this.findActiveMapping(row.coreUserId);
      if (checked && checked.zammadUserId !== zammadUserId)
        throw new IdentityMappingError('MAPPING_INTEGRITY');
      return checked;
    } catch (error) {
      if (error instanceof IdentityMappingError) {
        if (error.code === 'INVALID_MAPPING')
          throw new IdentityMappingError('MAPPING_INTEGRITY');
        throw error;
      }
      throw new IdentityMappingError('MAPPING_UNAVAILABLE');
    }
  }
  async findActiveMapping(coreUserId: string): Promise<IdentityMapping | null> {
    validateCoreUserId(coreUserId);
    try {
      const rows = await this.model
        .find({ instanceKey: this.scope.instanceKey, coreUserId })
        .limit(2)
        .lean()
        .exec();
      if (!rows.length) return null;
      if (rows.length !== 1)
        throw new IdentityMappingError('MAPPING_INTEGRITY');
      const row = validateIdentityMapping(rows[0]);
      const reverse = await this.model
        .find({
          instanceKey: this.scope.instanceKey,
          zammadUserId: row.zammadUserId,
        })
        .limit(2)
        .select('coreUserId')
        .lean()
        .exec();
      if (reverse.length !== 1 || reverse[0].coreUserId !== coreUserId)
        throw new IdentityMappingError('MAPPING_INTEGRITY');
      if (
        row.status !== 'ACTIVE' ||
        row.approvedGroupId !== this.scope.approvedGroupId
      )
        return null;
      return row;
    } catch (error) {
      if (error instanceof IdentityMappingError) {
        if (error.code === 'INVALID_MAPPING')
          throw new IdentityMappingError('MAPPING_INTEGRITY');
        throw error;
      }
      throw new IdentityMappingError('MAPPING_UNAVAILABLE');
    }
  }
  async findAnyMapping(coreUserId: string): Promise<IdentityMapping | null> {
    validateCoreUserId(coreUserId);
    try {
      const rows = await this.model
        .find({ instanceKey: this.scope.instanceKey, coreUserId })
        .limit(2)
        .lean()
        .exec();
      if (!rows.length) return null;
      if (rows.length !== 1)
        throw new IdentityMappingError('MAPPING_INTEGRITY');
      return validateIdentityMapping(rows[0]);
    } catch (error) {
      if (error instanceof IdentityMappingError) {
        if (error.code === 'INVALID_MAPPING')
          throw new IdentityMappingError('MAPPING_INTEGRITY');
        throw error;
      }
      throw new IdentityMappingError('MAPPING_UNAVAILABLE');
    }
  }
  async upsertActiveMapping(
    input: UpsertActiveMappingInput,
    context: UnitOfWorkContext,
  ): Promise<UpsertActiveMappingResult> {
    const session = requireTransactionSession(context);
    validateCoreUserId(input.coreUserId);
    validateCoreUserId(input.approvedByCoreUserId);
    if (!Number.isSafeInteger(input.zammadUserId) || input.zammadUserId <= 0) {
      throw new MappingProvisioningError('INVALID_REQUEST');
    }
    const existing = await this.model
      .findOne({
        instanceKey: this.scope.instanceKey,
        coreUserId: input.coreUserId,
      })
      .session(session)
      .lean()
      .exec();

    if (!existing) {
      const mapping = validateIdentityMapping({
        instanceKey: this.scope.instanceKey,
        approvedGroupId: this.scope.approvedGroupId,
        coreUserId: input.coreUserId,
        zammadUserId: input.zammadUserId,
        status: 'ACTIVE',
        revision: 1,
        approvedByCoreUserId: input.approvedByCoreUserId,
        approvalReference: input.approvalReference,
        validatedAt: input.now,
        createdAt: input.now,
        updatedAt: input.now,
      });
      try {
        await this.model.create([mapping], { session });
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw new MappingProvisioningError('CONFLICT');
        }
        throw new MappingProvisioningError('DEPENDENCY_FAILURE');
      }
      return { mapping, outcome: 'created' };
    }

    const validated = validateIdentityMapping(existing);
    if (
      validated.zammadUserId !== input.zammadUserId ||
      validated.approvedGroupId !== this.scope.approvedGroupId
    ) {
      throw new MappingProvisioningError('CONFLICT');
    }
    if (validated.status === 'ACTIVE') {
      return { mapping: validated, outcome: 'unchanged' };
    }

    const next = validateIdentityMapping({
      ...validated,
      status: 'ACTIVE',
      revision: validated.revision + 1,
      approvedByCoreUserId: input.approvedByCoreUserId,
      approvalReference: input.approvalReference,
      validatedAt: input.now,
      updatedAt: input.now,
    });
    const res = await this.model
      .updateOne(
        {
          instanceKey: this.scope.instanceKey,
          coreUserId: input.coreUserId,
          revision: validated.revision,
          status: 'REVOKED',
        },
        {
          $set: {
            status: next.status,
            revision: next.revision,
            approvedByCoreUserId: next.approvedByCoreUserId,
            approvalReference: next.approvalReference,
            validatedAt: next.validatedAt,
            updatedAt: next.updatedAt,
          },
        },
        { session },
      )
      .exec();
    if (res.matchedCount !== 1) {
      throw new MappingProvisioningError('CONFLICT');
    }
    return { mapping: next, outcome: 'reactivated' };
  }
  async revokeMapping(
    input: RevokeMappingInput,
    context: UnitOfWorkContext,
  ): Promise<IdentityMapping | null> {
    const session = requireTransactionSession(context);
    validateCoreUserId(input.coreUserId);
    validateCoreUserId(input.approvedByCoreUserId);
    const existing = await this.model
      .findOne({
        instanceKey: this.scope.instanceKey,
        coreUserId: input.coreUserId,
      })
      .session(session)
      .lean()
      .exec();
    if (!existing) return null;

    const validated = validateIdentityMapping(existing);
    if (validated.status === 'REVOKED') return null;

    const next = validateIdentityMapping({
      ...validated,
      status: 'REVOKED',
      revision: validated.revision + 1,
      approvedByCoreUserId: input.approvedByCoreUserId,
      approvalReference: input.approvalReference,
      validatedAt: input.now,
      updatedAt: input.now,
    });
    const res = await this.model
      .updateOne(
        {
          instanceKey: this.scope.instanceKey,
          coreUserId: input.coreUserId,
          revision: validated.revision,
          status: 'ACTIVE',
        },
        {
          $set: {
            status: next.status,
            revision: next.revision,
            approvedByCoreUserId: next.approvedByCoreUserId,
            approvalReference: next.approvalReference,
            validatedAt: next.validatedAt,
            updatedAt: next.updatedAt,
          },
        },
        { session },
      )
      .exec();
    if (res.matchedCount !== 1) {
      throw new MappingProvisioningError('CONFLICT');
    }
    return next;
  }
}

function requireTransactionSession(context: UnitOfWorkContext): ClientSession {
  const session = context as unknown as ClientSession;
  if (
    !session ||
    typeof session.inTransaction !== 'function' ||
    !session.inTransaction()
  ) {
    throw new MappingProvisioningError('DEPENDENCY_FAILURE');
  }
  return session;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 11000
  );
}

import type { UnitOfWorkContext } from '@platform/events';
import type { IdentityMapping } from '../domain/identity-mapping';

export interface UpsertActiveMappingInput {
  readonly coreUserId: string;
  readonly zammadUserId: number;
  readonly approvedByCoreUserId: string;
  readonly approvalReference: string;
  readonly now: Date;
}

export interface UpsertActiveMappingResult {
  readonly mapping: IdentityMapping;
  readonly outcome: 'created' | 'reactivated' | 'unchanged';
}

export interface RevokeMappingInput {
  readonly coreUserId: string;
  readonly approvedByCoreUserId: string;
  readonly approvalReference: string;
  readonly now: Date;
}

/** Transactional lifecycle read/write port for scoped Ticket identity mappings. */
export interface IdentityMappingSyncPort {
  findAnyMapping(coreUserId: string): Promise<IdentityMapping | null>;
  upsertActiveMapping(
    input: UpsertActiveMappingInput,
    context: UnitOfWorkContext,
  ): Promise<UpsertActiveMappingResult>;
  revokeMapping(
    input: RevokeMappingInput,
    context: UnitOfWorkContext,
  ): Promise<IdentityMapping | null>;
}

export const IDENTITY_MAPPING_SYNC_PORT = Symbol('IDENTITY_MAPPING_SYNC_PORT');

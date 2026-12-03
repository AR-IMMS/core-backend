import type { UnitOfWorkContext } from '@platform/events';
import type {
  AgentBinding,
  BindingIdentity,
  BindingRevocationResult,
  RevokeBindingInput,
} from './binding.types';

export type BindingProjectionResult =
  'CREATED' | 'EXISTS' | 'REVOKED' | 'CONFLICT';

export interface BindingProjectionPort {
  matchesActiveForNode(
    nodeId: string,
    snapshot: {
      readonly installationId: string;
      readonly bindingId: string;
    } | null,
    context: UnitOfWorkContext,
  ): Promise<boolean>;
  hasActiveForNode(
    nodeId: string,
    context?: UnitOfWorkContext,
  ): Promise<boolean>;
  upsert(
    input: BindingIdentity & { readonly createdAt: Date },
    context: UnitOfWorkContext,
  ): Promise<BindingProjectionResult>;
  findByBindingId(
    bindingId: string,
    context: UnitOfWorkContext,
  ): Promise<AgentBinding | null>;
  revoke(
    input: RevokeBindingInput,
    context: UnitOfWorkContext,
  ): Promise<BindingRevocationResult>;
}

export const BINDING_PROJECTION_PORT = Symbol('BINDING_PROJECTION_PORT');

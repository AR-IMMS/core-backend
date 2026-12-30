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
  findActiveForNode?(
    nodeId: string,
    context?: UnitOfWorkContext,
  ): Promise<(AgentBinding & { readonly source: 'fleet' | 'legacy' }) | null>;
  findActiveByAgentId?(
    agentId: string,
    enrollmentId?: string,
    context?: UnitOfWorkContext,
  ): Promise<AgentBinding | null>;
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
  revokeActive?(
    input: { readonly bindingId: string; readonly revokedAt: Date },
    context: UnitOfWorkContext,
  ): Promise<'REVOKED' | 'ALREADY_REVOKED' | 'NOT_FOUND'>;
}

export const BINDING_PROJECTION_PORT = Symbol('BINDING_PROJECTION_PORT');

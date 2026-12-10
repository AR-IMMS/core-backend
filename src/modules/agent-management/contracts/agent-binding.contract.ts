import type { UnitOfWorkContext } from '@platform/events';

export interface ActiveNodeBindingSnapshot {
  readonly bindingId: string;
  readonly invitationId: string;
  readonly installationId: string;
  readonly fleetBindingId?: string;
  readonly source: 'fleet' | 'legacy';
}

/** Read-only Agent binding status exposed to Asset & Topology. */
export interface AgentBindingQueries {
  /** Compare the complete active Fleet generation, including absence, in Core's transaction. */
  matchesActiveBindingForNode(
    nodeId: string,
    snapshot: {
      readonly installationId: string;
      readonly bindingId: string;
    } | null,
    context: UnitOfWorkContext,
  ): Promise<boolean>;
  hasActiveBindingForNode(
    nodeId: string,
    context: UnitOfWorkContext,
  ): Promise<boolean>;
  findActiveBindingForNode?(
    nodeId: string,
    context?: UnitOfWorkContext,
  ): Promise<ActiveNodeBindingSnapshot | null>;
}

export const AGENT_BINDING_QUERIES_PORT = Symbol('AGENT_BINDING_QUERIES_PORT');

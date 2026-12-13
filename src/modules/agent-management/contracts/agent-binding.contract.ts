import type { UnitOfWorkContext } from '@platform/events';
import type { FleetRevocationReason } from './fleet-agent-revoked.fact';

export interface ActiveNodeBindingSnapshot {
  readonly bindingId: string;
  readonly invitationId: string;
  readonly installationId: string;
  readonly fleetBindingId?: string;
  readonly source: 'fleet' | 'legacy';
}

export interface RevokeNodeAgentInTxInput {
  readonly nodeId: string;
  readonly reason: FleetRevocationReason;
  readonly actorId: string;
  readonly requestId: string;
  readonly clearAssetAgentProjection?: boolean;
}

export interface RevokeNodeAgentInTxResult {
  readonly hadActiveBinding: boolean;
  readonly bindingId: string | null;
  readonly agentId: string | null;
  readonly enrollmentId: string | null;
}

export interface AgentBindingCommands {
  revokeNodeAgentInTx(
    input: RevokeNodeAgentInTxInput,
    context: UnitOfWorkContext,
  ): Promise<RevokeNodeAgentInTxResult>;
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
export const AGENT_BINDING_COMMANDS_PORT = Symbol(
  'AGENT_BINDING_COMMANDS_PORT',
);

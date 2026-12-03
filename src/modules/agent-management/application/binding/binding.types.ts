/** Immutable identities for one enrollment generation. */
export interface BindingIdentity {
  readonly bindingId: string;
  readonly invitationId: string;
  readonly installationId: string;
  readonly nodeId: string;
  readonly fleetBindingId: string;
}

/** Legacy projections can lack a generation until verified synchronization. */
export interface AgentBinding extends Omit<BindingIdentity, 'fleetBindingId'> {
  readonly fleetBindingId?: string;
  readonly status: 'active' | 'revoked';
  readonly createdAt: Date;
  readonly revokedAt?: Date;
  readonly revocationOperationId?: string;
}

export interface RevokeBindingInput {
  readonly target: BindingIdentity;
  readonly operationId: string;
  readonly revokedAt: Date;
}

export type BindingRevocationResult =
  'REVOKED' | 'ALREADY_REVOKED' | 'NOT_FOUND' | 'CONFLICT';

/** A generation is a non-secret, exact Fleet identity, never inferred from Agent ID. */
export function isValidBindingIdentity(target: BindingIdentity): boolean {
  return (
    target.bindingId === `fleet:${target.invitationId}` &&
    [
      target.invitationId,
      target.installationId,
      target.nodeId,
      target.fleetBindingId,
    ].every(
      (value) =>
        typeof value === 'string' && value.length > 0 && value.trim() === value,
    )
  );
}

/** Check every immutable identity, not merely the Agent and Node IDs. */
export function matchesBinding(
  binding: AgentBinding,
  target: BindingIdentity,
): boolean {
  return (
    isValidBindingIdentity(target) &&
    binding.bindingId === target.bindingId &&
    binding.invitationId === target.invitationId &&
    binding.installationId === target.installationId &&
    binding.nodeId === target.nodeId &&
    binding.fleetBindingId === target.fleetBindingId
  );
}

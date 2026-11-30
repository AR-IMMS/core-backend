import type { AgentBinding, BindingIdentity } from '../binding/binding.types';
import type { EnrollmentOperation } from '../enrollment/enrollment-operation.port';
import {
  isValidBindingIdentity,
  matchesBinding,
} from '../binding/binding.types';
import { FleetConflictError } from '../ports/fleet/fleet-errors';
import type { PreparedUnlinkTarget } from './agent-unlink.types';

/** Enforce local invariants for both fresh finalization and canonical replay. */
export function classifyUnlinkTarget(
  binding: AgentBinding,
  enrollment: EnrollmentOperation,
  prepared: PreparedUnlinkTarget,
): 'ACTIVE' | 'FINALIZED' {
  const { target, operationId, enrollmentOperationId } = prepared;
  if (
    !matchesBinding(binding, target) ||
    enrollment.operationId !== enrollmentOperationId ||
    enrollment.invitationId !== target.invitationId ||
    enrollment.installationId !== target.installationId ||
    enrollment.nodeId !== target.nodeId ||
    enrollment.fleetBindingId !== target.fleetBindingId
  ) {
    throw new FleetConflictError('FLEET_UNLINK_TARGET_MISMATCH');
  }
  if (
    binding.status === 'active' &&
    enrollment.status === 'BOUND' &&
    binding.revocationOperationId === undefined &&
    enrollment.revocationOperationId === undefined &&
    binding.revokedAt === undefined &&
    enrollment.revokedAt === undefined
  )
    return 'ACTIVE';
  if (
    binding.status === 'revoked' &&
    enrollment.status === 'REVOKED' &&
    binding.revocationOperationId === operationId &&
    enrollment.revocationOperationId === operationId &&
    binding.revokedAt &&
    enrollment.revokedAt &&
    binding.revokedAt.getTime() === enrollment.revokedAt.getTime()
  )
    return 'FINALIZED';
  throw new FleetConflictError('FLEET_UNLINK_STATE_CONFLICT');
}

/** Legacy bindings must be reconciled from authoritative Fleet history first. */
export function bindingIdentity(binding: AgentBinding): BindingIdentity {
  if (!binding.fleetBindingId) {
    throw new FleetConflictError('FLEET_BINDING_GENERATION_UNKNOWN');
  }
  const target = {
    bindingId: binding.bindingId,
    invitationId: binding.invitationId,
    installationId: binding.installationId,
    nodeId: binding.nodeId,
    fleetBindingId: binding.fleetBindingId,
  };
  if (!isValidBindingIdentity(target))
    throw new FleetConflictError('FLEET_BINDING_GENERATION_UNKNOWN');
  return target;
}

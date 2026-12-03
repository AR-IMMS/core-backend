import type { BindingIdentity } from '../../application/binding/binding.types';
import type { NodeEligibilityPort } from '../../application/ports/node-eligibility.port';
import type { CloseGateResponse, GateState } from './fleet-lifecycle.contract';

/** A valid gate acquisition is not authority to substitute another binding. */
export function matchesGateTarget(
  gate: CloseGateResponse,
  target: BindingIdentity,
): boolean {
  return (
    gate.node_id === target.nodeId &&
    gate.active_binding !== null &&
    gate.active_binding.installation_id === target.installationId &&
    gate.active_binding.binding_id === target.fleetBindingId
  );
}

/** Preserve pre-existing closure and never reopen an ineligible Node. */
export function completionState(
  gate: CloseGateResponse,
  eligibility: Awaited<ReturnType<NodeEligibilityPort['getEligibility']>>,
): GateState {
  return gate.previous_state === 'OPEN' &&
    eligibility.exists === true &&
    eligibility.active === true &&
    eligibility.hasActivePlacement === true
    ? 'OPEN'
    : 'CLOSED';
}

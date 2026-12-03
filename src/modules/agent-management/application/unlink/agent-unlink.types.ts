import type { BindingIdentity } from '../binding/binding.types';
import type { FleetActorContext } from '../ports/fleet/fleet.types';

export interface PrepareUnlinkInput {
  readonly bindingId: string;
  readonly nodeId: string;
  readonly operationId: string;
}

/** Immutable target carried across the technical unlink and finalization. */
export interface PreparedUnlinkTarget {
  readonly operationId: string;
  readonly enrollmentOperationId: string;
  /** A fresh execution cannot infer historical gate completion from Core alone. */
  readonly alreadyFinalized?: true;
  readonly target: BindingIdentity;
}

/** Internal input; the caller must have confirmed Fleet technical success. */
export interface FinalizeUnlinkInput {
  readonly prepared: PreparedUnlinkTarget;
  readonly actor: FleetActorContext;
  readonly occurredAt: Date;
}

export interface FinalizeUnlinkResult {
  readonly bindingId: string;
  readonly operationId: string;
  readonly outcome: 'REVOKED';
  readonly revokedAt: Date;
}

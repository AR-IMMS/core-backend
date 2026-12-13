import { FleetUnavailableError } from '../../application/ports/fleet/fleet-errors';
import type { FleetInvitationPort } from '../../application/ports/fleet/fleet-invitation.port';
import type { FleetInstallationPort } from '../../application/ports/fleet/fleet-installation.port';
import type { FleetRevocationPort } from '../../application/ports/fleet/fleet-revocation.port';

export class DisabledFleetInvitationPort implements FleetInvitationPort {
  create(): Promise<never> {
    return Promise.reject(new FleetUnavailableError(false));
  }
  cancel(): Promise<never> {
    return Promise.reject(new FleetUnavailableError(false));
  }
}

export class DisabledFleetInstallationPort implements FleetInstallationPort {
  findById(): Promise<null> {
    return Promise.resolve(null);
  }
  findActiveByNode(): Promise<null> {
    // With the Fleet endpoint unset, this deployment remains in legacy-only
    // mode; configured-but-unavailable Fleet still fails closed in the client.
    return Promise.resolve(null);
  }
}

export class DisabledFleetRevocationPort implements FleetRevocationPort {
  revokeAgent(): Promise<never> {
    return Promise.reject(new FleetUnavailableError(false));
  }
}

/** Temporary Step 2->3 shim until Step 3 removes gate references from placement integration tests. */
export class DisabledFleetNodeEnrollmentGatePort {
  closeEnrollmentGate(input: {
    readonly nodeId: string;
    readonly operationId: string;
  }) {
    return Promise.resolve({
      nodeId: input.nodeId,
      operationId: input.operationId,
      version: 0,
      previousState: 'OPEN' as const,
      activeBinding: null,
    });
  }
  completeEnrollmentGate(): Promise<void> {
    return Promise.resolve();
  }
}

export function disabledFleetProxy<T extends object>(
  methodNames: readonly (keyof T)[],
): T {
  const out: Record<string, () => Promise<never>> = {};
  for (const name of methodNames) {
    out[String(name)] = () => Promise.reject(new FleetUnavailableError(false));
  }
  return out as T;
}

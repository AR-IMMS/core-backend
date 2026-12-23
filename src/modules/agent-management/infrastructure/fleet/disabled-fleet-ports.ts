import { FleetUnavailableError } from '../../application/ports/fleet/fleet-errors';
import type { FleetInstallationPort } from '../../application/ports/fleet/fleet-installation.port';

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

export function disabledFleetProxy<T extends object>(
  methodNames: readonly (keyof T)[],
): T {
  const out: Record<string, () => Promise<never>> = {};
  for (const name of methodNames) {
    out[String(name)] = () => Promise.reject(new FleetUnavailableError(false));
  }
  return out as T;
}

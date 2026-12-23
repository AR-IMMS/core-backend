import type { FleetActorContext } from './fleet.types';

export interface FleetRevocationPort {
  revokeAgent(input: {
    readonly agentId?: string;
    readonly enrollmentId?: string;
    readonly nodeId?: string;
    readonly reason?: string;
    readonly actor: FleetActorContext;
    readonly timeoutMs?: number;
    readonly retryable?: boolean;
  }): Promise<void>;
}

export const FLEET_REVOCATION_PORT = Symbol('FLEET_REVOCATION_PORT');

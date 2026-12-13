import type { FleetActorContext, FleetInvitationView } from './fleet.types';

export interface FleetInvitationPort {
  create(input: {
    readonly nodeId: string;
    readonly idempotencyKey: string;
    readonly requestedTtlSeconds: number;
    readonly targetAgentId?: string;
    readonly actor: FleetActorContext;
  }): Promise<FleetInvitationView>;
  cancel(input: {
    readonly invitationId: string;
    readonly actor: FleetActorContext;
  }): Promise<void>;
}

export const FLEET_INVITATION_PORT = Symbol('FLEET_INVITATION_PORT');

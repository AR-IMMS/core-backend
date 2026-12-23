import type {
  FleetActorContext,
  FleetInvitationListItem,
  FleetInvitationView,
} from './fleet.types';
import type { InvitationListQuery, Page } from '../../queries/fleet-read.port';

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
  list(
    query: InvitationListQuery,
    actor: FleetActorContext,
  ): Promise<Page<FleetInvitationListItem>>;
}

export const FLEET_INVITATION_PORT = Symbol('FLEET_INVITATION_PORT');

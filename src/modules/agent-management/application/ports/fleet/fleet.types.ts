export interface FleetActorContext {
  readonly actorId: string;
  readonly requestId: string;
  readonly actorRole?: string;
  readonly idempotencyKey?: string;
}

export type FleetInvitationState =
  'PENDING' | 'REDEEMED' | 'CANCELLED' | 'EXPIRED' | 'UNKNOWN';

export interface FleetInvitationView {
  readonly invitationId: string;
  readonly operationId: string;
  readonly nodeId: string;
  readonly status: FleetInvitationState;
  readonly expiresAt?: Date;
  readonly invitationToken?: string;
  readonly installationId?: string;
  readonly fleetBindingId?: string;
}

export interface FleetInstallationView {
  readonly installationId: string;
  readonly nodeId: string | null;
  readonly status: 'ACTIVE' | 'REVOKED' | 'UNKNOWN';
  readonly fleetBindingId?: string;
}

export interface FleetEnrollmentGate {
  readonly nodeId: string;
  readonly operationId: string;
  readonly version: number;
  readonly previousState: 'OPEN' | 'CLOSED';
  readonly activeBinding: {
    readonly installationId: string;
    readonly bindingId: string;
  } | null;
}

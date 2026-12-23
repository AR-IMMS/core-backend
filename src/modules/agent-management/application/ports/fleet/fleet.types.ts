export interface FleetActorContext {
  readonly actorId: string;
  readonly requestId: string;
  readonly actorRole?: string;
  readonly idempotencyKey?: string;
}

export type FleetInvitationState =
  'PENDING' | 'REDEEMED' | 'CANCELLED' | 'EXPIRED' | 'UNKNOWN';

export type FleetConnectivityStatus = 'ONLINE' | 'OFFLINE';

export type FleetManagedByStatus = 'MANUAL' | 'POLICY';

export type FleetConfigState = 'UNASSIGNED' | 'PENDING' | 'CONVERGED' | 'ERROR';

export interface FleetInvitationView {
  readonly invitationId: string;
  readonly nodeId: string;
  readonly status: FleetInvitationState;
  readonly expiresAt?: Date;
  readonly invitationToken?: string;
  readonly installationId?: string;
  readonly fleetBindingId?: string;
}

export interface FleetInvitationListItem {
  readonly invitationId: string;
  readonly nodeId: string;
  readonly status: FleetInvitationState;
  readonly expiresAt: string;
  readonly targetAgentId?: string;
  readonly agentId?: string;
  readonly enrollmentId?: string;
  readonly createdBy: string;
  readonly createdAt?: string;
}

export interface FleetAgentPolicyRef {
  readonly id: string;
  readonly name: string;
}

export interface FleetInstallationView {
  readonly installationId: string;
  readonly nodeId: string | null;
  readonly status: 'ACTIVE' | 'REVOKED' | 'UNKNOWN';
  readonly fleetBindingId?: string;
  readonly connectivity?: FleetConnectivityStatus;
  readonly lastSeenAt?: string | null;
  readonly configState?: FleetConfigState;
  readonly managedBy?: FleetManagedByStatus | null;
  readonly os?: string | null;
  readonly osVersion?: string | null;
  readonly env?: string | null;
  readonly hostname?: string | null;
  readonly primaryIp?: string | null;
  readonly collectorVersion?: string | null;
  readonly startedAt?: string | null;
  readonly policy?: FleetAgentPolicyRef | null;
}

import type { AgentBinding } from '../binding/binding.types';
import type {
  FleetActorContext,
  FleetConfigState,
  FleetConnectivityStatus,
  FleetInstallationView,
  FleetInvitationState,
  FleetManagedByStatus,
} from '../ports/fleet/fleet.types';
export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}
export interface PageQuery {
  readonly cursor?: string;
  readonly limit: number;
  readonly nodeId?: string;
}
export interface BindingQuery extends PageQuery {
  readonly installationId?: string;
  readonly status?: 'active' | 'revoked';
}
export interface InstallationQuery extends PageQuery {
  readonly status?: 'ACTIVE' | 'REVOKED';
  readonly search?: string;
  readonly connectivity?: FleetConnectivityStatus;
  readonly configState?: FleetConfigState;
  readonly os?: string;
  readonly env?: string;
  readonly managedBy?: FleetManagedByStatus;
  readonly searchNodeIds?: readonly string[];
}
export interface InvitationListQuery extends PageQuery {
  readonly status?: Exclude<FleetInvitationState, 'UNKNOWN'>;
  readonly targetAgentId?: string;
}
export interface FleetBindingReadPort {
  get(bindingId: string): Promise<AgentBinding | null>;
  list(query: BindingQuery): Promise<Page<AgentBinding>>;
  byGenerations(ids: readonly string[]): Promise<readonly AgentBinding[]>;
}
export interface FleetInstallationListPort {
  list(
    query: InstallationQuery,
    actor: FleetActorContext,
  ): Promise<Page<FleetInstallationView>>;
}
export const FLEET_BINDING_READ_PORT = Symbol('FLEET_BINDING_READ_PORT');
export const FLEET_INSTALLATION_LIST_PORT = Symbol(
  'FLEET_INSTALLATION_LIST_PORT',
);

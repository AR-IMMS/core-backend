import {
  ConfigState,
  ConnectivityStatus,
  ManagedByStatus,
  TrustStatus,
  type GetActiveAgentByNodeResponse,
  type GetAgentResponse,
  type ListAgentsResponse,
} from '@/generated/arimms/fleet/v1/fleet';
import {
  FleetNotFoundError,
  FleetProtocolError,
} from '../../application/ports/fleet/fleet-errors';
import type { FleetInstallationPort } from '../../application/ports/fleet/fleet-installation.port';
import type {
  FleetActorContext,
  FleetInstallationView,
} from '../../application/ports/fleet/fleet.types';
import type {
  FleetInstallationListPort,
  InstallationQuery,
  Page,
} from '../../application/queries/fleet-read.port';
import { FleetGrpcClient } from './fleet-grpc-client';
import { assertNonEmptyString, mapAgentView } from './fleet-grpc-validation';

export class FleetInstallationGrpcAdapter
  implements FleetInstallationPort, FleetInstallationListPort
{
  constructor(private readonly client: FleetGrpcClient) {}

  async findById(input: {
    readonly installationId: string;
    readonly actor: FleetActorContext;
  }): Promise<FleetInstallationView | null> {
    try {
      const res = await this.client.invoke<GetAgentResponse>(
        (stub, metadata, options, cb) =>
          stub.getAgent(
            { agentId: input.installationId },
            metadata,
            options,
            cb,
          ),
        { actor: input.actor, readOnly: true, retryable: true },
      );
      const view = mapAgentView(res.agent);
      if (view.installationId !== input.installationId) {
        throw new FleetProtocolError();
      }
      return view;
    } catch (error) {
      if (error instanceof FleetNotFoundError) return null;
      throw error;
    }
  }

  async findActiveByNode(input: {
    readonly nodeId: string;
    readonly actor: FleetActorContext;
  }): Promise<FleetInstallationView | null> {
    try {
      const res = await this.client.invoke<GetActiveAgentByNodeResponse>(
        (stub, metadata, options, cb) =>
          stub.getActiveAgentByNode(
            { nodeId: input.nodeId },
            metadata,
            options,
            cb,
          ),
        { actor: input.actor, readOnly: true, retryable: true },
      );
      const view = mapAgentView(res.agent);
      if (
        view.status !== 'ACTIVE' ||
        view.nodeId !== input.nodeId ||
        !view.fleetBindingId
      ) {
        throw new FleetProtocolError();
      }
      return view;
    } catch (error) {
      if (error instanceof FleetNotFoundError) return null;
      throw error;
    }
  }

  async list(
    query: InstallationQuery,
    actor: FleetActorContext,
  ): Promise<Page<FleetInstallationView>> {
    const res = await this.client.invoke<ListAgentsResponse>(
      (stub, metadata, options, cb) =>
        stub.listAgents(
          {
            ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
            limit: query.limit,
            ...(query.nodeId !== undefined ? { nodeId: query.nodeId } : {}),
            ...(query.status === 'ACTIVE'
              ? { trustStatus: TrustStatus.TRUST_STATUS_ACTIVE }
              : query.status === 'REVOKED'
                ? { trustStatus: TrustStatus.TRUST_STATUS_REVOKED }
                : {}),
            ...(query.search !== undefined && query.search.trim() !== ''
              ? { search: query.search.trim() }
              : {}),
            ...(query.connectivity === 'ONLINE'
              ? { connectivity: ConnectivityStatus.CONNECTIVITY_STATUS_ONLINE }
              : query.connectivity === 'OFFLINE'
                ? {
                    connectivity:
                      ConnectivityStatus.CONNECTIVITY_STATUS_OFFLINE,
                  }
                : {}),
            ...(query.configState === 'UNASSIGNED'
              ? { configState: ConfigState.CONFIG_STATE_UNASSIGNED }
              : query.configState === 'PENDING'
                ? { configState: ConfigState.CONFIG_STATE_PENDING }
                : query.configState === 'CONVERGED'
                  ? { configState: ConfigState.CONFIG_STATE_CONVERGED }
                  : query.configState === 'ERROR'
                    ? { configState: ConfigState.CONFIG_STATE_ERROR }
                    : {}),
            ...(query.os !== undefined && query.os.trim() !== ''
              ? { os: query.os.trim() }
              : {}),
            ...(query.env !== undefined && query.env.trim() !== ''
              ? { env: query.env.trim() }
              : {}),
            ...(query.managedBy === 'MANUAL'
              ? { managedBy: ManagedByStatus.MANAGED_BY_STATUS_MANUAL }
              : query.managedBy === 'POLICY'
                ? { managedBy: ManagedByStatus.MANAGED_BY_STATUS_POLICY }
                : {}),
            searchNodeIds: query.searchNodeIds ? [...query.searchNodeIds] : [],
          },
          metadata,
          options,
          cb,
        ),
      { actor, readOnly: true, retryable: true },
    );

    if (res.items.length > query.limit) {
      throw new FleetProtocolError();
    }
    const items = res.items.map((agent) => mapAgentView(agent));
    const seen = new Set<string>();
    for (let i = 0; i < items.length; i += 1) {
      const id = items[i].installationId;
      if (seen.has(id) || (i > 0 && items[i - 1].installationId >= id)) {
        throw new FleetProtocolError();
      }
      seen.add(id);
    }
    if (res.nextCursor !== undefined) {
      const nextCursor = assertNonEmptyString(res.nextCursor);
      if (
        items.length === 0 ||
        nextCursor !== items[items.length - 1].installationId
      ) {
        throw new FleetProtocolError();
      }
      return { items, nextCursor };
    }
    return { items, nextCursor: null };
  }
}

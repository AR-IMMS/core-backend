import {
  FleetNotFoundError,
  FleetProtocolError,
} from '../../application/ports/fleet/fleet-errors';
import type { FleetInstallationPort } from '../../application/ports/fleet/fleet-installation.port';
import type {
  FleetActorContext,
  FleetInstallationView,
} from '../../application/ports/fleet/fleet.types';
import { FleetHttpClient } from './fleet-http-client';
import type {
  FleetInstallationListPort,
  InstallationQuery,
  Page,
} from '../../application/queries/fleet-read.port';

export class FleetInstallationHttpAdapter
  implements FleetInstallationPort, FleetInstallationListPort
{
  constructor(private readonly client: FleetHttpClient) {}

  async findById(input: {
    readonly installationId: string;
    readonly actor: FleetActorContext;
  }): Promise<FleetInstallationView | null> {
    return this.find(
      'installations/' + encodeURIComponent(input.installationId),
      input.actor,
      input.installationId,
      'installation_id',
    );
  }

  async findActiveByNode(input: {
    readonly nodeId: string;
    readonly actor: FleetActorContext;
  }): Promise<FleetInstallationView | null> {
    return this.find(
      'nodes/' + encodeURIComponent(input.nodeId) + '/active-installation',
      input.actor,
      input.nodeId,
      'node_id',
    );
  }

  async list(
    query: InstallationQuery,
    actor: FleetActorContext,
  ): Promise<Page<FleetInstallationView>> {
    const params = new URLSearchParams({ limit: String(query.limit) });
    if (query.cursor) params.set('cursor', query.cursor);
    if (query.nodeId) params.set('node_id', query.nodeId);
    if (query.status) params.set('status', query.status);
    const value = await this.client.request<unknown>({
      method: 'GET',
      path: `installations?${params}`,
      actor,
      operationId: 'read:installations',
    });
    if (
      !isRecord(value) ||
      !Array.isArray(value.items) ||
      value.items.length > query.limit ||
      (value.next_cursor !== null && typeof value.next_cursor !== 'string')
    )
      throw new FleetProtocolError();
    const items: FleetInstallationView[] = [];
    let previous = query.cursor ?? '';
    for (const item of value.items as unknown[]) {
      if (
        !isInstallation(item) ||
        item.installation_id <= previous ||
        (query.nodeId && item.node_id !== query.nodeId) ||
        (query.status && item.status !== query.status)
      )
        throw new FleetProtocolError();
      previous = item.installation_id;
      items.push({
        installationId: item.installation_id,
        nodeId: item.node_id || null,
        status: item.status,
        fleetBindingId: item.credential_id,
      });
    }
    if (
      value.next_cursor !== null &&
      (items.length !== query.limit || value.next_cursor !== previous)
    )
      throw new FleetProtocolError();
    return { items, nextCursor: value.next_cursor };
  }

  private async find(
    path: string,
    actor: FleetActorContext,
    expectedId: string,
    expectedIdentityField: 'installation_id' | 'node_id',
  ): Promise<FleetInstallationView | null> {
    try {
      const value = await this.client.request<unknown>({
        method: 'GET',
        path,
        actor,
        operationId: 'read:' + expectedId,
      });
      if (
        !isInstallation(value) ||
        value[expectedIdentityField] !== expectedId
      ) {
        throw new FleetProtocolError();
      }
      return {
        installationId: value.installation_id,
        nodeId: value.node_id ?? null,
        status: value.status,
        ...(value.credential_id ? { fleetBindingId: value.credential_id } : {}),
      };
    } catch (error) {
      if (error instanceof FleetNotFoundError) return null;
      throw error;
    }
  }
}

interface InstallationResponse {
  readonly installation_id: string;
  readonly node_id?: string | null;
  readonly status: FleetInstallationView['status'];
  readonly credential_id?: string;
}

function isInstallation(value: unknown): value is InstallationResponse {
  return (
    isRecord(value) &&
    typeof value['installation_id'] === 'string' &&
    (value['credential_id'] === undefined ||
      (typeof value['credential_id'] === 'string' &&
        value['credential_id'].trim() === value['credential_id'] &&
        value['credential_id'].length > 0)) &&
    (value['node_id'] === undefined ||
      value['node_id'] === null ||
      typeof value['node_id'] === 'string') &&
    (value['status'] === 'ACTIVE' ||
      value['status'] === 'REVOKED' ||
      value['status'] === 'UNKNOWN')
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

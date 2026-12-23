import type { AssetId } from '@modules/asset-topology/contracts';
import {
  FleetInstallationQueries,
  FleetInvitationQueries,
  bindingView,
} from '../fleet-queries';
import { operationView } from '../../operations/fleet-operation.use-cases';

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const ENROLLMENT_ID = '22222222-2222-4222-8222-222222222222';
const NODE_ID = '33333333-3333-4333-8333-333333333333' as AssetId;
const ACTOR = { actorId: 'admin-1', requestId: 'req-1' };

describe('Fleet public vocabulary projections', () => {
  it('projects agent_id, trust_status, and asset_association cleanly', async () => {
    const queries = new FleetInstallationQueries(
      {
        findById: jest.fn().mockResolvedValue({
          installationId: AGENT_ID,
          nodeId: NODE_ID,
          status: 'ACTIVE',
          fleetBindingId: ENROLLMENT_ID,
        }),
        findActiveByNode: jest.fn(),
      },
      { list: jest.fn() },
      {
        get: jest.fn(),
        list: jest.fn(),
        byGenerations: jest.fn().mockResolvedValue([
          {
            bindingId: 'fleet:inv-1',
            invitationId: 'inv-1',
            installationId: AGENT_ID,
            nodeId: NODE_ID,
            fleetBindingId: ENROLLMENT_ID,
            status: 'active',
            createdAt: new Date('2026-12-01T00:00:00.000Z'),
          },
        ]),
      },
      {
        getAssets: jest
          .fn()
          .mockResolvedValue([{ id: NODE_ID, name: 'Node A' }]),
      },
    );

    await expect(queries.get(AGENT_ID, ACTOR)).resolves.toEqual({
      agent_id: AGENT_ID,
      node: { id: NODE_ID, name: 'Node A' },
      hostname: null,
      primary_ip: null,
      os: null,
      os_version: null,
      env: null,
      collector_version: null,
      started_at: null,
      trust_status: 'ACTIVE',
      connectivity: 'OFFLINE',
      last_seen_at: null,
      config_state: 'UNASSIGNED',
      managed_by: null,
      policy: null,
      asset_association: {
        asset_association_id: 'fleet:inv-1',
        association_status: 'ACTIVE',
      },
    });
  });

  it('projects binding and restart operation public fields', () => {
    expect(
      bindingView({
        bindingId: 'fleet:inv-1',
        invitationId: 'inv-1',
        installationId: AGENT_ID,
        nodeId: NODE_ID,
        fleetBindingId: ENROLLMENT_ID,
        status: 'revoked',
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
        revokedAt: new Date('2026-12-01T01:00:00.000Z'),
        revocationOperationId: 'a'.repeat(64),
      }),
    ).toEqual({
      asset_association_id: 'fleet:inv-1',
      invitation_id: 'inv-1',
      agent_id: AGENT_ID,
      node_id: NODE_ID,
      association_status: 'REVOKED',
      created_at: '2026-12-01T00:00:00.000Z',
      revoked_at: '2026-12-01T01:00:00.000Z',
      revocation_operation_id: 'a'.repeat(64),
    });

    expect(
      operationView({
        operation_id: 'op-restart-1',
        agent_id: AGENT_ID,
        status: 'VERIFIED_HEALTHY',
        previous_start_time_unix_nano: '100',
        new_start_time_unix_nano: '200',
        requested_at: '2026-12-01T00:00:00.000Z',
        verified_at: '2026-12-01T00:00:04.000Z',
      }),
    ).toEqual({
      operation_id: 'op-restart-1',
      type: 'COLLECTOR_RESTART',
      agent_id: AGENT_ID,
      target: { type: 'AGENT', id: AGENT_ID },
      status: 'VERIFIED_HEALTHY',
      previous_start_time: '100',
      new_start_time: '200',
      requested_at: '2026-12-01T00:00:00.000Z',
      completed_at: '2026-12-01T00:00:04.000Z',
      error: null,
    });

    expect(
      operationView({
        operation_id: 'op-upgrade-1',
        operation_type: 'BINARY_UPGRADE',
        agent_id: AGENT_ID,
        status: 'VERIFIED_HEALTHY',
        previous_start_time_unix_nano: '100',
        new_start_time_unix_nano: '200',
        requested_at: '2026-12-17T00:00:00.000Z',
        verified_at: '2026-12-17T00:00:25.000Z',
        package_name: 'ar-imms-otelcol',
        previous_version: '0.3.0',
        target_version: '0.4.0',
        new_version: '0.4.0',
        package_status: 'INSTALLED',
        rolled_back: false,
      }),
    ).toEqual({
      operation_id: 'op-upgrade-1',
      type: 'BINARY_UPGRADE',
      agent_id: AGENT_ID,
      target: { type: 'AGENT', id: AGENT_ID },
      status: 'VERIFIED_HEALTHY',
      previous_start_time: '100',
      new_start_time: '200',
      requested_at: '2026-12-17T00:00:00.000Z',
      completed_at: '2026-12-17T00:00:25.000Z',
      error: null,
      upgrade: {
        package_name: 'ar-imms-otelcol',
        previous_version: '0.3.0',
        target_version: '0.4.0',
        new_version: '0.4.0',
        package_status: 'INSTALLED',
        rolled_back: false,
      },
    });
  });

  it('resolves matching asset IDs on search and projects enriched agent fields', async () => {
    const pagesList = jest.fn().mockResolvedValue({
      items: [
        {
          installationId: AGENT_ID,
          nodeId: NODE_ID,
          status: 'ACTIVE',
          fleetBindingId: ENROLLMENT_ID,
          connectivity: 'ONLINE',
          lastSeenAt: '2026-12-23T12:15:30.000Z',
          configState: 'CONVERGED',
          managedBy: 'POLICY',
          os: 'linux',
          osVersion: 'Ubuntu 22.04 LTS',
          env: 'prod',
          hostname: 'edge-01',
          primaryIp: '10.0.0.10',
          collectorVersion: '0.4.0',
          startedAt: '2026-12-22T06:00:00.000Z',
          policy: { id: 'pol-1', name: 'Linux-Web' },
        },
      ],
      nextCursor: null,
    });
    const searchAssetIdsByName = jest.fn().mockResolvedValue([NODE_ID]);
    const queries = new FleetInstallationQueries(
      { findById: jest.fn(), findActiveByNode: jest.fn() },
      { list: pagesList },
      {
        get: jest.fn(),
        list: jest.fn(),
        byGenerations: jest.fn().mockResolvedValue([]),
      },
      {
        getAssets: jest.fn().mockResolvedValue([
          {
            id: NODE_ID,
            name: 'Server-01',
            assetTypeId: 'type-1' as never,
            lifecycleState: 'ACTIVE',
            currentPlacement: null,
          },
        ]),
        searchAssetIdsByName,
      },
    );

    const page = await queries.list(
      {
        limit: 20,
        search: 'Server-01',
        connectivity: 'ONLINE',
        configState: 'CONVERGED',
      },
      ACTOR,
    );

    expect(searchAssetIdsByName).toHaveBeenCalledWith('Server-01', 100);
    expect(pagesList).toHaveBeenCalledWith(
      expect.objectContaining({
        limit: 20,
        search: 'Server-01',
        connectivity: 'ONLINE',
        configState: 'CONVERGED',
        searchNodeIds: [NODE_ID],
      }),
      ACTOR,
    );
    expect(page.items[0]).toMatchObject({
      agent_id: AGENT_ID,
      connectivity: 'ONLINE',
      last_seen_at: '2026-12-23T12:15:30.000Z',
      config_state: 'CONVERGED',
      managed_by: 'POLICY',
      os: 'linux',
      os_version: 'Ubuntu 22.04 LTS',
      env: 'prod',
      hostname: 'edge-01',
      primary_ip: '10.0.0.10',
      collector_version: '0.4.0',
      started_at: '2026-12-22T06:00:00.000Z',
      policy: { id: 'pol-1', name: 'Linux-Web' },
    });
  });

  it('lists secret-free invitations enriched with Asset names', async () => {
    const invitations = {
      create: jest.fn(),
      cancel: jest.fn(),
      list: jest.fn().mockResolvedValue({
        items: [
          {
            invitationId: 'inv-1',
            nodeId: NODE_ID,
            status: 'PENDING',
            expiresAt: '2026-12-23T12:10:00.000Z',
            createdBy: 'admin-1',
            createdAt: '2026-12-23T12:00:00.000Z',
          },
        ],
        nextCursor: 'inv-1',
      }),
    };
    const queries = new FleetInvitationQueries(invitations, {
      getAssets: jest.fn().mockResolvedValue([
        {
          id: NODE_ID,
          name: 'Server-01',
          assetTypeId: 'type-1' as never,
          lifecycleState: 'ACTIVE',
          currentPlacement: null,
        },
      ]),
    });

    const page = await queries.list({ limit: 20, status: 'PENDING' }, ACTOR);
    expect(page).toEqual({
      items: [
        {
          invitation_id: 'inv-1',
          status: 'PENDING',
          expires_at: '2026-12-23T12:10:00.000Z',
          created_by: 'admin-1',
          created_at: '2026-12-23T12:00:00.000Z',
          node: { id: NODE_ID, name: 'Server-01' },
        },
      ],
      nextCursor: 'inv-1',
    });
  });
});

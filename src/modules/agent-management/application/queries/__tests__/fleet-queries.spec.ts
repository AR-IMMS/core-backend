import type { AssetId } from '@modules/asset-topology/contracts';
import { FleetInstallationQueries, bindingView } from '../fleet-queries';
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
      trust_status: 'ACTIVE',
      node: { id: NODE_ID, name: 'Node A' },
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
});

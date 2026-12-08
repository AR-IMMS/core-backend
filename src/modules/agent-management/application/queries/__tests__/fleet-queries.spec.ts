import type { AssetId } from '@modules/asset-topology/contracts';
import {
  FleetInstallationQueries,
  GetFleetInvitationUseCase,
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
      trust_status: 'ACTIVE',
      node: { id: NODE_ID, name: 'Node A' },
      asset_association: {
        asset_association_id: 'fleet:inv-1',
        association_status: 'ACTIVE',
      },
    });
  });

  it('projects invitation, binding, and unlink operation public fields', async () => {
    const invitations = new GetFleetInvitationUseCase(
      {
        begin: jest.fn(),
        recordInvitation: jest.fn(),
        findByIdempotencyHash: jest.fn(),
        findByInvitationId: jest.fn().mockResolvedValue({
          operationId: 'op-1',
          invitationId: 'inv-1',
          nodeId: NODE_ID,
          status: 'BOUND',
          installationId: AGENT_ID,
          expiresAt: new Date('2026-12-02T00:00:00.000Z'),
        }),
        markBound: jest.fn(),
        markRevoked: jest.fn(),
      },
      { create: jest.fn(), getByOperation: jest.fn(), cancel: jest.fn() },
    );

    await expect(invitations.execute('inv-1', ACTOR)).resolves.toEqual({
      invitation_id: 'inv-1',
      operation_id: 'op-1',
      node_id: NODE_ID,
      status: 'BOUND',
      agent_id: AGENT_ID,
      asset_association_id: 'fleet:inv-1',
      expires_at: '2026-12-02T00:00:00.000Z',
    });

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
        operationId: 'a'.repeat(64),
        nodeId: NODE_ID,
        bindingId: 'fleet:inv-1',
        status: 'COMPLETED',
        requestedAt: '2026-12-01T00:00:00.000Z',
        completedAt: '2026-12-01T00:00:01.000Z',
        failureCode: null,
      }),
    ).toEqual({
      operation_id: 'a'.repeat(64),
      type: 'AGENT_UNLINK',
      target: { type: 'ASSET_ASSOCIATION', id: 'fleet:inv-1' },
      status: 'COMPLETED',
      requested_at: '2026-12-01T00:00:00.000Z',
      completed_at: '2026-12-01T00:00:01.000Z',
      error: null,
    });
  });
});

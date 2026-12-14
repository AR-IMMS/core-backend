import { GetFleetInventorySummaryUseCase } from '../fleet-inventory-summary.query';

describe('GetFleetInventorySummaryUseCase', () => {
  const actor = { actorId: 'user-1', requestId: 'req-1' };

  it('returns connectivity.online_rate = 0 when ACTIVE agents is 0', async () => {
    const query = new GetFleetInventorySummaryUseCase({
      getSummary: jest.fn().mockResolvedValue({
        generatedAt: new Date('2026-12-14T04:18:00.000Z'),
        lifecycle: {
          totalAgents: 2,
          activeNodes: 0,
          recentlyEnrolled24h: 0,
          byTrustStatus: { active: 0, revoked: 2 },
        },
        connectivity: {
          byStatus: { online: 0, offline: 0 },
          onlineRate: 0,
          stale24h: 0,
        },
        configuration: {
          byState: { converged: 0, pending: 0, error: 0, unassigned: 0 },
        },
      }),
    });

    await expect(query.execute(actor)).resolves.toMatchObject({
      lifecycle: { by_trust_status: { ACTIVE: 0, REVOKED: 2 } },
      connectivity: { online_rate: 0 },
    });
  });

  it('rounds connectivity.online_rate to 4 decimal places and maps nested V2 shape', async () => {
    const query = new GetFleetInventorySummaryUseCase({
      getSummary: jest.fn().mockResolvedValue({
        generatedAt: new Date('2026-12-14T04:18:00.000Z'),
        lifecycle: {
          totalAgents: 11,
          activeNodes: 9,
          recentlyEnrolled24h: 4,
          byTrustStatus: { active: 9, revoked: 2 },
        },
        connectivity: {
          byStatus: { online: 3, offline: 6 },
          onlineRate: 0.3333,
          stale24h: 2,
        },
        configuration: {
          byState: { converged: 5, pending: 2, error: 1, unassigned: 1 },
        },
      }),
    });

    await expect(query.execute(actor)).resolves.toEqual({
      generated_at: '2026-12-14T04:18:00.000Z',
      lifecycle: {
        total_agents: 11,
        active_nodes: 9,
        recently_enrolled_24h: 4,
        by_trust_status: { ACTIVE: 9, REVOKED: 2 },
      },
      connectivity: {
        by_status: { ONLINE: 3, OFFLINE: 6 },
        online_rate: 0.3333,
        stale_24h: 2,
      },
      configuration: {
        by_state: {
          CONVERGED: 5,
          PENDING: 2,
          ERROR: 1,
          UNASSIGNED: 1,
        },
      },
    });
  });
});

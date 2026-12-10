import { GetFleetInventorySummaryUseCase } from '../fleet-inventory-summary.query';

describe('GetFleetInventorySummaryUseCase', () => {
  const actor = { actorId: 'user-1', requestId: 'req-1' };

  it('returns active_online_rate = 0 when total active agents is 0', async () => {
    const query = new GetFleetInventorySummaryUseCase({
      getSummary: jest.fn().mockResolvedValue({
        generatedAt: new Date('2026-12-10T07:30:00.000Z'),
        totalAgents: 2,
        activeNodes: 0,
        onlineActiveAgents: 0,
        offlineActiveAgents: 0,
        unknownConnectivityActiveAgents: 0,
        staleAgents24h: 0,
        recentlyEnrolled24h: 0,
        byStatus: { active: 0, revoked: 2, unknown: 0 },
        byConfigState: {
          effective: 0,
          inProgress: 0,
          failed: 0,
          driftOrConflict: 0,
          unassigned: 0,
        },
      }),
    });

    await expect(query.execute(actor)).resolves.toMatchObject({
      active_online_rate: 0,
      by_status: { ACTIVE: 0, REVOKED: 2, UNKNOWN: 0 },
    });
  });

  it('computes active_online_rate and maps snake_case DTO fields', async () => {
    const query = new GetFleetInventorySummaryUseCase({
      getSummary: jest.fn().mockResolvedValue({
        generatedAt: new Date('2026-12-10T07:30:00.000Z'),
        totalAgents: 120,
        activeNodes: 98,
        onlineActiveAgents: 90,
        offlineActiveAgents: 6,
        unknownConnectivityActiveAgents: 2,
        staleAgents24h: 5,
        recentlyEnrolled24h: 12,
        byStatus: { active: 98, revoked: 20, unknown: 2 },
        byConfigState: {
          effective: 80,
          inProgress: 10,
          failed: 2,
          driftOrConflict: 1,
          unassigned: 5,
        },
      }),
    });

    await expect(query.execute(actor)).resolves.toEqual({
      generated_at: '2026-12-10T07:30:00.000Z',
      total_agents: 120,
      active_nodes: 98,
      online_active_agents: 90,
      offline_active_agents: 6,
      unknown_connectivity_active_agents: 2,
      active_online_rate: 0.9184,
      stale_agents_24h: 5,
      recently_enrolled_24h: 12,
      by_status: { ACTIVE: 98, REVOKED: 20, UNKNOWN: 2 },
      by_config_state: {
        EFFECTIVE: 80,
        IN_PROGRESS: 10,
        FAILED: 2,
        DRIFT_OR_CONFLICT: 1,
        UNASSIGNED: 5,
      },
    });
  });
});

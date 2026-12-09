import { NotImplementedException } from '@nestjs/common';
import { HTTP_ROUTE_POLICY_METADATA } from '@platform/http/api';
import type { ListAuditEventsUseCase } from '../../application/list-audit-events.use-case';
import { FleetAuditController } from '../fleet-audit.controller';

describe('FleetAuditController', () => {
  const execute = jest.fn();
  const controller = new FleetAuditController({
    execute,
  } as unknown as ListAuditEventsUseCase);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('enforces fleet:read permission on both fleet audit endpoints', () => {
    for (const method of ['listFleetAuditEvents', 'listAgentAuditEvents']) {
      const handler = Object.getOwnPropertyDescriptor(
        FleetAuditController.prototype,
        method,
      )?.value as object;
      expect(Reflect.getMetadata(HTTP_ROUTE_POLICY_METADATA, handler)).toEqual({
        kind: 'permissions',
        permissions: ['fleet:read'],
      });
    }
  });

  it('queries producer=agent-management with fleetAgentId and revisionId filters', async () => {
    const agentId = '11111111-1111-4111-8111-111111111111';
    const revisionId = '22222222-2222-4222-8222-222222222222';
    execute.mockResolvedValue({
      items: [
        {
          eventId: 'evt-1',
          eventType: 'audit.fact',
          eventVersion: 2,
          producer: 'agent-management',
          actor: { type: 'user', id: 'admin-1' },
          action: 'fleet.deployment.created',
          resource: { type: 'fleet.deployment', id: 'dep-1' },
          occurredAt: new Date('2026-12-09T01:00:00.000Z'),
          recordedAt: new Date('2026-12-09T01:00:01.000Z'),
          context: { request_id: 'req-1' },
          changes: [{ field: 'revision_id', after: revisionId }],
        },
      ],
      nextCursor: null,
    });

    const page = await controller.listFleetAuditEvents({
      agent_id: agentId,
      actor_id: 'admin-1',
      action: 'fleet.deployment.created',
      revision_id: revisionId,
      limit: 25,
    });
    expect(page.items).toHaveLength(1);
    const calls = execute.mock.calls as Array<
      [{ pageSize: number; filters: Record<string, unknown> }]
    >;
    expect(calls[0][0]).toMatchObject({
      pageSize: 25,
      filters: {
        producer: 'agent-management',
        fleetAgentId: agentId,
        actorId: 'admin-1',
        action: 'fleet.deployment.created',
        revisionId,
      },
    });

    await controller.listAgentAuditEvents({ agentId }, { limit: 10 });
    expect(calls[1][0]).toMatchObject({
      pageSize: 10,
      filters: {
        producer: 'agent-management',
        fleetAgentId: agentId,
      },
    });
  });

  it('returns 501 BRANCH guards for SIEM export and hash-chained audit ledger queries', async () => {
    await expect(
      controller.listFleetAuditEvents({ export: 'siem' }),
    ).rejects.toBeInstanceOf(NotImplementedException);

    await expect(
      controller.listFleetAuditEvents({ verify_hash_chain: 'true' }),
    ).rejects.toBeInstanceOf(NotImplementedException);
  });
});

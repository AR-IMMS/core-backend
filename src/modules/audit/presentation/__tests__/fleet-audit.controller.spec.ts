import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { HTTP_ROUTE_POLICY_METADATA } from '@platform/http/api';
import type { AuthenticatedHumanContext } from '@modules/iam';
import type { ListAuditEventsUseCase } from '../../application/list-audit-events.use-case';
import { FleetAuditController } from '../fleet-audit.controller';

const auditorPrincipal = {
  userId: 'admin-1',
  role: 'IT_ADMIN',
  effectivePermissions: ['fleet:read', 'audit:read'],
} as unknown as AuthenticatedHumanContext;

const technicianPrincipal = {
  userId: 'tech-1',
  role: 'TECHNICIAN',
  effectivePermissions: ['fleet:read'],
} as unknown as AuthenticatedHumanContext;

describe('FleetAuditController', () => {
  const execute = jest.fn();
  const verifyHashChain = jest.fn();
  const controller = new FleetAuditController({
    execute,
    verifyHashChain,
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

    const page = (await controller.listFleetAuditEvents({
      agent_id: agentId,
      actor_id: 'admin-1',
      action: 'fleet.deployment.created',
      revision_id: revisionId,
      limit: 25,
    })) as { items: unknown[] };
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

  it('exports NDJSON/CEF for SIEM and verifies the audit hash chain', async () => {
    execute.mockResolvedValue({
      items: [
        {
          eventId: 'evt-export-1',
          eventType: 'audit.fact',
          eventVersion: 2,
          producer: 'agent-management',
          actor: { type: 'user', id: 'admin-1' },
          action: 'fleet.deployment.created',
          resource: { type: 'fleet.deployment', id: 'dep-1' },
          occurredAt: new Date('2026-12-09T01:00:00.000Z'),
          recordedAt: new Date('2026-12-09T01:00:01.000Z'),
          context: {},
          changes: [],
        },
      ],
      nextCursor: null,
    });
    verifyHashChain.mockResolvedValue({
      valid: true,
      checked_count: 1,
      latest_seq: 1,
      latest_hash: 'a'.repeat(64),
    });

    const ndjson = await controller.listFleetAuditEvents(
      { export: 'ndjson' },
      undefined,
      auditorPrincipal,
    );
    expect(typeof ndjson).toBe('string');
    expect(ndjson as string).toContain('evt-export-1');

    const cef = await controller.listFleetAuditEvents(
      { export: 'cef' },
      undefined,
      auditorPrincipal,
    );
    expect(cef as string).toContain('CEF:0|AR-IMMS|ControlPlane|0.2|');

    await expect(
      controller.listFleetAuditEvents(
        { export: 'xml' },
        undefined,
        auditorPrincipal,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    const verified = await controller.listFleetAuditEvents(
      { verify_hash_chain: 'true' },
      undefined,
      auditorPrincipal,
    );
    expect(verified).toMatchObject({ valid: true, checked_count: 1 });
  });

  it('rejects export and hash-chain verification without audit:read permission', async () => {
    await expect(
      controller.listFleetAuditEvents(
        { export: 'ndjson' },
        undefined,
        technicianPrincipal,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      controller.listFleetAuditEvents(
        { verify_hash_chain: 'true' },
        undefined,
        technicianPrincipal,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

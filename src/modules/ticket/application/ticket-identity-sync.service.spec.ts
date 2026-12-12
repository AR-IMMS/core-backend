import type { HumanDirectoryPort } from '@modules/iam';
import type {
  OutboxWriterPort,
  UnitOfWorkContext,
  UnitOfWorkPort,
} from '@platform/events';
import type { IdentityMapping } from '../domain/identity-mapping';
import type { IdentityMappingSyncPort } from './identity-mapping-sync.port';
import { TicketIdentitySyncService } from './ticket-identity-sync.service';
import {
  ZammadAgentProvisioningError,
  type ZammadAgentProvisioningPort,
} from './zammad-agent-provisioning.port';

describe('TicketIdentitySyncService', () => {
  const scope = { instanceKey: 'test-scope', approvedGroupId: 2 };
  const now = new Date('2026-12-12T06:00:00.000Z');

  function makeHarness() {
    const store = new Map<string, IdentityMapping>();
    const outboxFacts: unknown[] = [];
    const context = { marker: 'uow' } as unknown as UnitOfWorkContext;

    const getIdentity = jest.fn<
      ReturnType<HumanDirectoryPort['getIdentity']>,
      Parameters<HumanDirectoryPort['getIdentity']>
    >();
    const listActiveByRoles = jest.fn<
      ReturnType<HumanDirectoryPort['listActiveByRoles']>,
      Parameters<HumanDirectoryPort['listActiveByRoles']>
    >();
    const identities: HumanDirectoryPort = {
      getIdentity,
      listActiveByRoles,
    };

    const ensureEligibleAgent = jest.fn<
      ReturnType<ZammadAgentProvisioningPort['ensureEligibleAgent']>,
      Parameters<ZammadAgentProvisioningPort['ensureEligibleAgent']>
    >(() => Promise.resolve({ zammadUserId: 21, created: true }));
    const revokeGroupAccess = jest.fn<
      ReturnType<ZammadAgentProvisioningPort['revokeGroupAccess']>,
      Parameters<ZammadAgentProvisioningPort['revokeGroupAccess']>
    >(() => Promise.resolve(undefined));
    const agentProvisioning: ZammadAgentProvisioningPort = {
      ensureEligibleAgent,
      revokeGroupAccess,
    };

    const mappingSync: IdentityMappingSyncPort = {
      findAnyMapping: jest.fn((coreUserId) =>
        Promise.resolve(store.get(coreUserId) ?? null),
      ),
      upsertActiveMapping: jest.fn((input) => {
        const existing = store.get(input.coreUserId);
        if (!existing) {
          const created: IdentityMapping = {
            ...scope,
            coreUserId: input.coreUserId,
            zammadUserId: input.zammadUserId,
            status: 'ACTIVE',
            revision: 1,
            approvedByCoreUserId: input.approvedByCoreUserId,
            approvalReference: input.approvalReference,
            validatedAt: input.now,
            createdAt: input.now,
            updatedAt: input.now,
          };
          store.set(input.coreUserId, created);
          return Promise.resolve({
            mapping: created,
            outcome: 'created' as const,
          });
        }
        if (existing.status === 'ACTIVE') {
          return Promise.resolve({
            mapping: existing,
            outcome: 'unchanged' as const,
          });
        }
        const reactivated: IdentityMapping = {
          ...existing,
          status: 'ACTIVE',
          revision: existing.revision + 1,
          approvedByCoreUserId: input.approvedByCoreUserId,
          approvalReference: input.approvalReference,
          validatedAt: input.now,
          updatedAt: input.now,
        };
        store.set(input.coreUserId, reactivated);
        return Promise.resolve({
          mapping: reactivated,
          outcome: 'reactivated' as const,
        });
      }),
      revokeMapping: jest.fn((input) => {
        const existing = store.get(input.coreUserId);
        if (!existing || existing.status === 'REVOKED') {
          return Promise.resolve(null);
        }
        const revoked: IdentityMapping = {
          ...existing,
          status: 'REVOKED',
          revision: existing.revision + 1,
          approvedByCoreUserId: input.approvedByCoreUserId,
          approvalReference: input.approvalReference,
          validatedAt: input.now,
          updatedAt: input.now,
        };
        store.set(input.coreUserId, revoked);
        return Promise.resolve(revoked);
      }),
    };

    const uow: UnitOfWorkPort = {
      run: jest.fn((fn) => fn(context)),
    };
    const outbox: OutboxWriterPort = {
      append: jest.fn((fact) => {
        outboxFacts.push(fact);
        return Promise.resolve();
      }),
    };

    const service = new TicketIdentitySyncService(
      identities,
      agentProvisioning,
      mappingSync,
      uow,
      outbox,
      scope,
      () => now,
    );

    return {
      service,
      getIdentity,
      listActiveByRoles,
      ensureEligibleAgent,
      revokeGroupAccess,
      store,
      outboxFacts,
    };
  }

  it('provisions Zammad Agent + ACTIVE mapping for active OPERATOR/TECHNICIAN and is idempotent on repeat', async () => {
    const { service, ensureEligibleAgent, store, outboxFacts } = makeHarness();

    const first = await service.syncUser(
      {
        userId: 'user-op-1',
        email: 'op1@example.test',
        username: 'op1',
        displayName: 'Op One',
        role: 'OPERATOR',
        status: 'ACTIVE',
      },
      { actorUserId: 'admin-1', approvalReference: 'iam-lifecycle:created:1' },
    );
    expect(first).toEqual({
      userId: 'user-op-1',
      action: 'created',
      status: 'ACTIVE',
      zammadUserId: 21,
    });
    expect(store.get('user-op-1')?.status).toBe('ACTIVE');
    expect(outboxFacts).toHaveLength(1);

    const repeat = await service.syncUser(
      {
        userId: 'user-op-1',
        email: 'op1@example.test',
        username: 'op1',
        displayName: 'Op One',
        role: 'OPERATOR',
        status: 'ACTIVE',
      },
      { actorUserId: 'admin-1', approvalReference: 'backfill:admin-1' },
    );
    expect(repeat).toEqual({
      userId: 'user-op-1',
      action: 'unchanged',
      status: 'ACTIVE',
      zammadUserId: 21,
    });
    expect(ensureEligibleAgent).toHaveBeenCalledTimes(2);
    expect(outboxFacts).toHaveLength(1);
  });

  it('revokes mapping & Zammad group access when user is deactivated or demoted to IT_ADMIN, and can reactivate', async () => {
    const { service, revokeGroupAccess, store, outboxFacts } = makeHarness();

    await service.syncUser(
      {
        userId: 'user-tech-1',
        email: 'tech1@example.test',
        username: 'tech1',
        displayName: null,
        role: 'TECHNICIAN',
        status: 'ACTIVE',
      },
      { actorUserId: 'admin-1', approvalReference: 'ref-1' },
    );

    const revoked = await service.syncUser(
      {
        userId: 'user-tech-1',
        email: 'tech1@example.test',
        username: 'tech1',
        displayName: null,
        role: 'IT_ADMIN',
        status: 'ACTIVE',
      },
      { actorUserId: 'admin-1', approvalReference: 'ref-2' },
    );
    expect(revoked).toEqual({
      userId: 'user-tech-1',
      action: 'revoked',
      status: 'REVOKED',
      zammadUserId: 21,
    });
    expect(revokeGroupAccess).toHaveBeenCalledWith(21);
    expect(store.get('user-tech-1')?.status).toBe('REVOKED');

    const reactivated = await service.syncUser(
      {
        userId: 'user-tech-1',
        email: 'tech1@example.test',
        username: 'tech1',
        displayName: null,
        role: 'TECHNICIAN',
        status: 'ACTIVE',
      },
      { actorUserId: 'admin-1', approvalReference: 'ref-3' },
    );
    expect(reactivated).toEqual({
      userId: 'user-tech-1',
      action: 'reactivated',
      status: 'ACTIVE',
      zammadUserId: 21,
    });
    expect(store.get('user-tech-1')?.revision).toBe(3);
    expect(outboxFacts).toHaveLength(3);
  });

  it('continues backfilling remaining eligible users when one Zammad call fails', async () => {
    const { service, listActiveByRoles, ensureEligibleAgent } = makeHarness();
    listActiveByRoles.mockResolvedValue([
      {
        userId: 'user-1',
        email: 'u1@example.test',
        username: 'u1',
        displayName: null,
        role: 'OPERATOR',
        status: 'ACTIVE',
      },
      {
        userId: 'user-2',
        email: 'u2@example.test',
        username: 'u2',
        displayName: null,
        role: 'TECHNICIAN',
        status: 'ACTIVE',
      },
    ]);
    ensureEligibleAgent
      .mockRejectedValueOnce(
        new ZammadAgentProvisioningError('UPSTREAM_UNAVAILABLE'),
      )
      .mockResolvedValueOnce({ zammadUserId: 33, created: true });

    const summary = await service.backfillEligibleUsers('admin-1');
    expect(summary).toEqual({
      total: 2,
      created: 1,
      reactivated: 0,
      unchanged: 0,
      failed: 1,
      failures: [{ userId: 'user-1', code: 'UPSTREAM_UNAVAILABLE' }],
    });
  });

  it('revokes orphaned mapping on resyncUser when IAM user no longer exists', async () => {
    const { service, getIdentity, store } = makeHarness();
    await service.syncUser(
      {
        userId: 'user-del-1',
        email: 'del@example.test',
        username: 'del',
        displayName: null,
        role: 'OPERATOR',
        status: 'ACTIVE',
      },
      { actorUserId: 'admin-1', approvalReference: 'ref-1' },
    );
    getIdentity.mockResolvedValueOnce(null);

    const res = await service.resyncUser('user-del-1', 'admin-1');
    expect(res).toEqual({
      userId: 'user-del-1',
      action: 'revoked',
      status: 'REVOKED',
      zammadUserId: 21,
    });
    expect(store.get('user-del-1')?.status).toBe('REVOKED');
  });
});

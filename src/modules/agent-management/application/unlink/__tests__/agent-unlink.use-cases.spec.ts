import type {
  BusinessFactEnvelope,
  OutboxWriterPort,
  UnitOfWorkContext,
  UnitOfWorkPort,
} from '@platform/events';
import { parseAuditFactPayloadV2 } from '@platform/events';
import type {
  AgentBinding,
  BindingIdentity,
} from '../../binding/binding.types';
import type { BindingProjectionPort } from '../../binding/binding-projection.port';
import type {
  EnrollmentOperation,
  EnrollmentOperationPort,
} from '../../enrollment/enrollment-operation.port';
import {
  FleetConflictError,
  FleetNotFoundError,
} from '../../ports/fleet/fleet-errors';
import { PrepareAgentUnlinkUseCase } from '../prepare-agent-unlink.use-case';
import { FinalizeAgentUnlinkUseCase } from '../finalize-agent-unlink.use-case';

const target: BindingIdentity = {
  bindingId: 'fleet:invite-1',
  invitationId: 'invite-1',
  installationId: 'agent-1',
  nodeId: 'node-1',
  fleetBindingId: 'generation-1',
};
const prepared = {
  operationId: 'unlink-1',
  enrollmentOperationId: 'enroll-1',
  target,
};
const occurredAt = new Date('2026-11-30T00:00:00Z');
const input = {
  prepared,
  actor: { actorId: 'admin-1', requestId: 'request-1' },
  occurredAt,
};
const active: AgentBinding = {
  ...target,
  status: 'active',
  createdAt: occurredAt,
};
const bound: EnrollmentOperation = {
  operationId: prepared.enrollmentOperationId,
  idempotencyHash: 'key',
  fingerprint: 'fingerprint',
  actorId: 'admin-1',
  invitationId: target.invitationId,
  installationId: target.installationId,
  nodeId: target.nodeId,
  fleetBindingId: target.fleetBindingId,
  status: 'BOUND',
};
const revoked: AgentBinding = {
  ...active,
  status: 'revoked',
  revokedAt: occurredAt,
  revocationOperationId: prepared.operationId,
};
const revokedOperation: EnrollmentOperation = {
  ...bound,
  status: 'REVOKED',
  revokedAt: occurredAt,
  revocationOperationId: prepared.operationId,
};

function fixture() {
  const context = {} as UnitOfWorkContext;
  const unitOfWork: UnitOfWorkPort = { run: (work) => work(context) };
  const bindings = {
    matchesActiveForNode: jest.fn(),
    hasActiveForNode: jest.fn(),
    upsert: jest.fn(),
    findByBindingId: jest.fn().mockResolvedValue(active),
    revoke: jest.fn().mockResolvedValue('REVOKED'),
  } satisfies BindingProjectionPort;
  const operations = {
    findByIdempotencyHash: jest.fn(),
    begin: jest.fn(),
    recordInvitation: jest.fn(),
    markBound: jest.fn(),
    findByInvitationId: jest.fn().mockResolvedValue(bound),
    markRevoked: jest.fn().mockResolvedValue(undefined),
  } satisfies EnrollmentOperationPort;
  const outbox = {
    append: jest.fn<
      Promise<void>,
      [BusinessFactEnvelope<unknown>, UnitOfWorkContext]
    >(() => Promise.resolve()),
  } satisfies OutboxWriterPort;
  const assetAgentProjection = {
    setActiveAgent: jest.fn().mockResolvedValue(undefined),
    clearActiveAgent: jest.fn().mockResolvedValue(undefined),
  };
  return {
    context,
    bindings,
    operations,
    outbox,
    assetAgentProjection,
    prepare: new PrepareAgentUnlinkUseCase(bindings, operations, unitOfWork),
    finalize: new FinalizeAgentUnlinkUseCase(
      bindings,
      operations,
      unitOfWork,
      outbox,
      assetAgentProjection,
    ),
  };
}

describe('Core agent unlink components', () => {
  const request = {
    bindingId: target.bindingId,
    nodeId: target.nodeId,
    operationId: prepared.operationId,
  };

  test('prepares only the exact business generation without mutation', async () => {
    const f = fixture();
    await expect(f.prepare.execute(request)).resolves.toEqual(prepared);
    expect(f.bindings.findByBindingId).toHaveBeenCalledWith(
      target.bindingId,
      f.context,
    );
    expect(f.operations.findByInvitationId).toHaveBeenCalledWith(
      target.invitationId,
      f.context,
    );
    expect(f.bindings.revoke).not.toHaveBeenCalled();
    expect(f.operations.markRevoked).not.toHaveBeenCalled();
  });

  test.each([null, { ...active, nodeId: 'another-node' }])(
    'rejects a missing or unrelated business binding',
    async (binding) => {
      const f = fixture();
      f.bindings.findByBindingId.mockResolvedValue(binding);
      await expect(f.prepare.execute(request)).rejects.toBeInstanceOf(
        FleetNotFoundError,
      );
    },
  );

  test.each([
    { ...active, fleetBindingId: undefined },
    { ...active, fleetBindingId: 'different-generation' },
    { ...active, revocationOperationId: 'unexpected' },
    revoked,
  ])(
    'rejects legacy, inconsistent or already revoked targets for a different operation',
    async (binding) => {
      const f = fixture();
      f.bindings.findByBindingId.mockResolvedValue(binding);
      await expect(
        f.prepare.execute({ ...request, operationId: 'new-operation' }),
      ).rejects.toBeInstanceOf(FleetConflictError);
      expect(f.bindings.revoke).not.toHaveBeenCalled();
    },
  );

  test.each([
    null,
    { ...bound, status: 'SYNC_PENDING' },
    { ...bound, status: 'REVOKED' },
    { ...bound, installationId: 'different-agent' },
    { ...bound, fleetBindingId: 'new-generation' },
    { ...bound, invitationId: 'different-invitation' },
  ])(
    'rejects missing, terminal or mismatched enrollment records',
    async (operation) => {
      const f = fixture();
      f.operations.findByInvitationId.mockResolvedValue(operation);
      await expect(f.finalize.execute(input)).rejects.toBeInstanceOf(
        FleetConflictError,
      );
      expect(f.bindings.revoke).not.toHaveBeenCalled();
      expect(f.outbox.append).not.toHaveBeenCalled();
    },
  );

  test('writes both business records and one valid audit fact in the same context', async () => {
    const f = fixture();
    await expect(f.finalize.execute(input)).resolves.toEqual({
      bindingId: target.bindingId,
      operationId: prepared.operationId,
      outcome: 'REVOKED',
      revokedAt: occurredAt,
    });
    expect(f.bindings.revoke).toHaveBeenCalledWith(
      { target, operationId: prepared.operationId, revokedAt: occurredAt },
      f.context,
    );
    expect(f.operations.markRevoked).toHaveBeenCalledWith(
      {
        target,
        enrollmentOperationId: prepared.enrollmentOperationId,
        revocationOperationId: prepared.operationId,
        revokedAt: occurredAt,
      },
      f.context,
    );
    expect(f.outbox.append).toHaveBeenCalledTimes(1);
    const fact = f.outbox.append.mock.calls[0]?.[0];
    expect(fact).toBeDefined();
    if (!fact) throw new Error('Expected an audit fact to be appended');
    expect(fact.resource).toEqual({
      type: 'agent-management.fleet-binding',
      id: target.bindingId,
      sequence: 2,
    });
    expect(parseAuditFactPayloadV2(fact.payload, () => false).action).toBe(
      'agent_management.fleet_binding.revoked',
    );
    expect(f.outbox.append).toHaveBeenCalledWith(fact, f.context);
    expect(f.assetAgentProjection.clearActiveAgent).toHaveBeenCalledWith(
      {
        assetId: target.nodeId,
        agentId: target.installationId,
        bindingGeneration: target.fleetBindingId,
      },
      f.context,
    );
    expect(() =>
      parseAuditFactPayloadV2(fact.payload, () => false),
    ).not.toThrow();
    const retry = fixture();
    await retry.finalize.execute(input);
    expect(retry.outbox.append).toHaveBeenCalledWith(
      expect.objectContaining({ event_id: fact.event_id }),
      retry.context,
    );
  });

  test('canonical replay returns original timestamp without another mutation or audit', async () => {
    const f = fixture();
    f.bindings.findByBindingId.mockResolvedValue(revoked);
    f.operations.findByInvitationId.mockResolvedValue(revokedOperation);
    await expect(f.prepare.execute(request)).resolves.toEqual({
      ...prepared,
      alreadyFinalized: true,
    });
    await expect(
      f.finalize.execute({ ...input, occurredAt: new Date('2026-12-01') }),
    ).resolves.toMatchObject({ revokedAt: occurredAt });
    expect(f.bindings.revoke).not.toHaveBeenCalled();
    expect(f.operations.markRevoked).not.toHaveBeenCalled();
    expect(f.outbox.append).not.toHaveBeenCalled();
    expect(f.assetAgentProjection.clearActiveAgent).toHaveBeenCalledWith(
      {
        assetId: target.nodeId,
        agentId: target.installationId,
        bindingGeneration: target.fleetBindingId,
      },
      f.context,
    );
  });

  test.each([
    { ...revokedOperation, revocationOperationId: 'other-operation' },
    { ...revokedOperation, revokedAt: new Date('2026-12-01') },
    bound,
  ])(
    'does not accept inconsistent revocation as canonical success',
    async (operation) => {
      const f = fixture();
      f.bindings.findByBindingId.mockResolvedValue(revoked);
      f.operations.findByInvitationId.mockResolvedValue(operation);
      await expect(f.finalize.execute(input)).rejects.toBeInstanceOf(
        FleetConflictError,
      );
      expect(f.outbox.append).not.toHaveBeenCalled();
    },
  );

  test.each(['CONFLICT', 'NOT_FOUND', 'ALREADY_REVOKED'])(
    'fails closed if conditional write returns %s',
    async (result) => {
      const f = fixture();
      f.bindings.revoke.mockResolvedValue(result);
      await expect(f.finalize.execute(input)).rejects.toBeInstanceOf(
        FleetConflictError,
      );
      expect(f.operations.markRevoked).not.toHaveBeenCalled();
    },
  );

  test('does not append audit when enrollment mutation throws', async () => {
    const f = fixture();
    f.operations.markRevoked.mockRejectedValue(
      new Error('database unavailable'),
    );
    await expect(f.finalize.execute(input)).rejects.toThrow(
      'database unavailable',
    );
    expect(f.outbox.append).not.toHaveBeenCalled();
  });

  test('propagates audit append failure to the transaction owner', async () => {
    const f = fixture();
    f.outbox.append.mockRejectedValue(new Error('audit unavailable'));
    await expect(f.finalize.execute(input)).rejects.toThrow(
      'audit unavailable',
    );
  });
});

import * as restate from '@restatedev/restate-sdk';
import type { PrepareAgentUnlinkUseCase } from '../../../application/unlink/prepare-agent-unlink.use-case';
import type { FinalizeAgentUnlinkUseCase } from '../../../application/unlink/finalize-agent-unlink.use-case';
import {
  FleetConflictError,
  FleetNotFoundError,
} from '../../../application/ports/fleet/fleet-errors';
import type {
  FinalizeUnlinkInput,
  PreparedUnlinkTarget,
} from '../../../application/unlink/agent-unlink.types';
import { AgentUnlinkWorkflow } from '../agent-unlink.workflow';
import {
  unlinkOperationId,
  type AgentUnlinkWorkflowStatus,
} from '../agent-unlink-workflow.types';
import type { CloseGateResponse } from '../fleet-lifecycle.contract';

const agentId = '11111111-1111-4111-8111-111111111111';
const enrollmentId = '22222222-2222-4222-8222-222222222222';
const otherAgentId = '33333333-3333-4333-8333-333333333333';
const otherEnrollmentId = '44444444-4444-4444-8444-444444444444';

const input = {
  bindingId: 'fleet:invitation',
  nodeId: 'node',
  actorId: 'admin',
  requestId: 'request',
};
const operationId = unlinkOperationId(input.bindingId);
const prepared: PreparedUnlinkTarget = {
  operationId,
  enrollmentOperationId: 'enrollment',
  target: {
    bindingId: input.bindingId,
    invitationId: 'invitation',
    nodeId: input.nodeId,
    installationId: agentId,
    fleetBindingId: enrollmentId,
  },
};
const gate: CloseGateResponse = {
  node_id: input.nodeId,
  operation_id: operationId,
  version: 4,
  previous_state: 'OPEN',
  active_binding: { installation_id: agentId, binding_id: enrollmentId },
};
const revokedAt = new Date('2026-11-30T12:00:00Z');
const eligibility = { exists: true, active: true, hasActivePlacement: true };

/** Local execution-order harness, not a Restate durability simulator. */
function fixture() {
  const order: string[] = [];
  const finalizedInputs: FinalizeUnlinkInput[] = [];
  const prepare = jest.fn().mockImplementation(() => {
    order.push('prepare');
    return Promise.resolve(prepared);
  });
  const finalize = jest
    .fn<
      ReturnType<FinalizeAgentUnlinkUseCase['execute']>,
      Parameters<FinalizeAgentUnlinkUseCase['execute']>
    >()
    .mockImplementation((finalizeInput) => {
      order.push('finalize');
      finalizedInputs.push(finalizeInput);
      return Promise.resolve({
        bindingId: finalizeInput.prepared.target.bindingId,
        operationId: finalizeInput.prepared.operationId,
        outcome: 'REVOKED',
        revokedAt,
      });
    });
  const nodes = {
    getEligibility: jest.fn().mockImplementation(() => {
      order.push('eligibility');
      return Promise.resolve(eligibility);
    }),
  };
  const fleet = {
    CloseEnrollmentGate: jest.fn().mockImplementation(() => {
      order.push('close');
      return Promise.resolve(gate);
    }),
    UnlinkInstallation: jest.fn().mockImplementation(() => {
      order.push('unlink');
      return Promise.resolve({ completed: true });
    }),
    CompleteEnrollmentGate: jest.fn().mockImplementation(() => {
      order.push('complete');
      return Promise.resolve({ completed: true });
    }),
  };
  const state = new Map<string, AgentUnlinkWorkflowStatus>();
  const ctx = {
    key: operationId,
    run: <T>(_name: string, action: () => T | Promise<T>) =>
      Promise.resolve().then(action),
    serviceClient: () => fleet,
    set: (key: string, value: AgentUnlinkWorkflowStatus) =>
      state.set(key, value),
    get: (key: string) => Promise.resolve(state.get(key) ?? null),
  } as unknown as restate.WorkflowContext;
  const outcomes = {
    find: jest.fn(),
    record: jest.fn().mockResolvedValue(undefined),
  };
  const workflow = new AgentUnlinkWorkflow(
    { execute: prepare } as unknown as PrepareAgentUnlinkUseCase,
    { execute: finalize } as unknown as FinalizeAgentUnlinkUseCase,
    nodes,
    outcomes,
  );
  return {
    workflow,
    outcomes,
    ctx,
    prepare,
    finalize,
    finalizedInputs,
    nodes,
    fleet,
    order,
    run: () => workflow.run(ctx, input),
  };
}

describe('AgentUnlinkWorkflow native handler logic', () => {
  it('has a stable binding-scoped identity and distinct new generations', () => {
    expect(unlinkOperationId(input.bindingId)).toBe(operationId);
    expect(unlinkOperationId('fleet:new-invitation')).not.toBe(operationId);
  });

  it('registers a native workflow and starts with no status', async () => {
    const f = fixture();
    expect(f.workflow.getDefinition().name).toBe('AgentUnlinkWorkflow');
    await expect(f.workflow.getStatus(f.ctx)).resolves.toBeNull();
  });

  it('rejects wrong workflow key before any effect', async () => {
    const f = fixture();
    await expect(
      f.workflow.run(f.ctx, { ...input, bindingId: 'fleet:other' }),
    ).rejects.toBeInstanceOf(restate.TerminalError);
    expect(f.order).toEqual([]);
  });

  it('runs exact business and native technical steps in order', async () => {
    const f = fixture();
    await expect(f.run()).resolves.toMatchObject({
      stage: 'COMPLETED',
      revokedAt: revokedAt.toISOString(),
    });
    expect(f.order).toEqual([
      'prepare',
      'close',
      'unlink',
      'finalize',
      'eligibility',
      'complete',
    ]);
    expect(f.fleet.UnlinkInstallation).toHaveBeenCalledWith({
      schema_version: 2,
      node_id: input.nodeId,
      operation_id: operationId,
      agent_id: agentId,
      expected_binding_id: enrollmentId,
      gate_version: 4,
    });
    expect(f.finalizedInputs[0]).toMatchObject({
      prepared,
      actor: { actorId: input.actorId, requestId: input.requestId },
    });
    expect(f.finalizedInputs[0]?.occurredAt).toBeInstanceOf(Date);
    expect(f.fleet.CompleteEnrollmentGate).toHaveBeenCalledWith({
      schema_version: 2,
      node_id: input.nodeId,
      operation_id: operationId,
      version: 4,
      state: 'OPEN',
    });
    await expect(f.workflow.getStatus(f.ctx)).resolves.toMatchObject({
      stage: 'COMPLETED',
    });
  });

  it.each([new FleetNotFoundError(), new FleetConflictError('LEGACY')])(
    'rejects invalid local target without acquiring a gate',
    async (error) => {
      const f = fixture();
      f.prepare.mockRejectedValue(error);
      await expect(f.run()).resolves.toMatchObject({ stage: 'REJECTED' });
      expect(f.fleet.CloseEnrollmentGate).not.toHaveBeenCalled();
    },
  );

  it('does not infer gate completion from a historical business finalization', async () => {
    const f = fixture();
    f.prepare.mockResolvedValue({ ...prepared, alreadyFinalized: true });
    await expect(f.run()).resolves.toMatchObject({
      stage: 'RECONCILIATION_REQUIRED',
      failureCode: 'HISTORICAL_FINALIZATION',
    });
    expect(f.fleet.CloseEnrollmentGate).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { installation_id: agentId, binding_id: otherEnrollmentId },
    { installation_id: otherAgentId, binding_id: enrollmentId },
  ])(
    'safely aborts a valid acquisition with mismatching target %j',
    async (active_binding) => {
      const f = fixture();
      f.fleet.CloseEnrollmentGate.mockResolvedValue({
        ...gate,
        active_binding,
      });
      await expect(f.run()).resolves.toMatchObject({ stage: 'REJECTED' });
      expect(f.fleet.UnlinkInstallation).not.toHaveBeenCalled();
      expect(f.finalize).not.toHaveBeenCalled();
      expect(f.fleet.CompleteEnrollmentGate).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { ...gate, version: 0 },
    { ...gate, operation_id: 'other' },
    { ...gate, node_id: 'other' },
    {
      ...gate,
      active_binding: { installation_id: agentId, binding_id: 'not-uuidv4' },
    },
    {
      ...gate,
      active_binding: { installation_id: 'not-uuid', binding_id: enrollmentId },
    },
    null,
  ])('holds an invalid or unconfirmed acquisition %j', async (response) => {
    const f = fixture();
    f.fleet.CloseEnrollmentGate.mockResolvedValue(response);
    await expect(f.run()).resolves.toMatchObject({
      stage: 'RECONCILIATION_REQUIRED',
    });
    expect(f.fleet.UnlinkInstallation).not.toHaveBeenCalled();
    expect(f.fleet.CompleteEnrollmentGate).not.toHaveBeenCalled();
  });

  it('does not assume terminal acquisition conflict proves no side effect', async () => {
    const f = fixture();
    f.fleet.CloseEnrollmentGate.mockRejectedValue(
      new restate.TerminalError('conflict', { errorCode: 409 }),
    );
    await expect(f.run()).resolves.toMatchObject({
      stage: 'RECONCILIATION_REQUIRED',
    });
    expect(f.fleet.CompleteEnrollmentGate).not.toHaveBeenCalled();
  });

  it.each([
    { exists: false, active: false, hasActivePlacement: false },
    { ...eligibility, active: false },
    { ...eligibility, hasActivePlacement: false },
  ])('never opens an ineligible Node', async (value) => {
    const f = fixture();
    f.nodes.getEligibility.mockResolvedValue(value);
    await expect(f.run()).resolves.toMatchObject({ stage: 'COMPLETED' });
    expect(f.fleet.CompleteEnrollmentGate).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'CLOSED' }),
    );
  });

  it('preserves pre-existing closure', async () => {
    const f = fixture();
    f.fleet.CloseEnrollmentGate.mockResolvedValue({
      ...gate,
      previous_state: 'CLOSED',
    });
    await expect(f.run()).resolves.toMatchObject({ stage: 'COMPLETED' });
    expect(f.fleet.CompleteEnrollmentGate).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'CLOSED' }),
    );
  });

  it('never finalizes or opens after an unconfirmed technical unlink', async () => {
    const f = fixture();
    f.fleet.UnlinkInstallation.mockResolvedValue({ completed: false });
    await expect(f.run()).resolves.toMatchObject({
      stage: 'RECONCILIATION_REQUIRED',
    });
    expect(f.finalize).not.toHaveBeenCalled();
    expect(f.fleet.CompleteEnrollmentGate).not.toHaveBeenCalled();
  });

  it('never opens after a terminal finalization conflict', async () => {
    const f = fixture();
    f.finalize.mockRejectedValue(new FleetConflictError('STATE_CONFLICT'));
    await expect(f.run()).resolves.toMatchObject({
      stage: 'RECONCILIATION_REQUIRED',
    });
    expect(f.fleet.CompleteEnrollmentGate).not.toHaveBeenCalled();
  });

  it('propagates infrastructure errors to native retry without releasing the gate', async () => {
    const f = fixture();
    const error = new Error('database unavailable');
    f.finalize.mockRejectedValue(error);
    await expect(f.run()).rejects.toBe(error);
    expect(f.fleet.CompleteEnrollmentGate).not.toHaveBeenCalled();
    await expect(f.workflow.getStatus(f.ctx)).resolves.toMatchObject({
      stage: 'FINALIZING',
    });
  });

  it('requires gate completion acknowledgement', async () => {
    const f = fixture();
    f.fleet.CompleteEnrollmentGate.mockResolvedValue({ completed: false });
    await expect(f.run()).resolves.toMatchObject({
      stage: 'RECONCILIATION_REQUIRED',
      revokedAt: revokedAt.toISOString(),
    });
  });
  it('does not expose COMPLETED before terminal evidence is persisted', async () => {
    const f = fixture();
    f.outcomes.record.mockRejectedValueOnce(new Error('receipt unavailable'));
    await expect(f.run()).rejects.toThrow('receipt unavailable');
    await expect(f.workflow.getStatus(f.ctx)).resolves.toMatchObject({
      stage: 'COMPLETING_GATE',
    });
  });
});

/* eslint-disable @typescript-eslint/unbound-method -- Jest mocks are inspected by assertion helpers. */
import * as restate from '@restatedev/restate-sdk';
import type { UnitOfWorkPort } from '@platform/events';
import type { AssetLifecycleCascadeExecutorPort } from '@modules/asset-topology/contracts';
import type { BindingProjectionPort } from '../../../application/binding/binding-projection.port';
import type { PrepareAgentUnlinkUseCase } from '../../../application/unlink/prepare-agent-unlink.use-case';
import type { FinalizeAgentUnlinkUseCase } from '../../../application/unlink/finalize-agent-unlink.use-case';
import { AssetLifecycleCascadeWorkflow } from '../asset-lifecycle-cascade.workflow';
import type { AssetLifecycleCascadeWorkflowInput } from '../asset-lifecycle-cascade-workflow.types';
import type { CloseGateResponse } from '../fleet-lifecycle.contract';

const agentId = '11111111-1111-4111-8111-111111111111';
const gen1 = '22222222-2222-4222-8222-222222222222';
const gen2 = '33333333-3333-4333-8333-333333333333';

const baseInput: AssetLifecycleCascadeWorkflowInput = {
  operationId: 'op-cascade-1',
  nodeId: 'node-1',
  action: 'PURGE',
  target: {
    bindingId: 'fleet:invite-1',
    invitationId: 'invite-1',
    installationId: agentId,
    fleetBindingId: gen1,
  },
  actorId: 'admin-1',
  requestId: 'req-1',
};

const closeGateOk: CloseGateResponse = {
  node_id: 'node-1',
  operation_id: 'op-cascade-1',
  version: 7,
  previous_state: 'OPEN',
  active_binding: { installation_id: agentId, binding_id: gen1 },
};

function setup() {
  const order: string[] = [];
  const prepare = {
    execute: jest.fn().mockImplementation(() => {
      order.push('prepare');
      return Promise.resolve({
        operationId: baseInput.operationId,
        enrollmentOperationId: 'enroll-1',
        target: { ...baseInput.target, nodeId: baseInput.nodeId },
      });
    }),
  };
  const finalize = {
    execute: jest.fn().mockImplementation(() => {
      order.push('finalize');
      return Promise.resolve({
        bindingId: baseInput.target.bindingId,
        operationId: baseInput.operationId,
        outcome: 'REVOKED',
        revokedAt: new Date('2026-12-10T00:00:00Z'),
      });
    }),
  };
  const bindings: jest.Mocked<BindingProjectionPort> = {
    matchesActiveForNode: jest.fn(),
    hasActiveForNode: jest.fn(),
    upsert: jest.fn(),
    findByBindingId: jest.fn(),
    revoke: jest.fn(),
  };
  const unitOfWork: UnitOfWorkPort = { run: (work) => work({} as never) };
  const executor: jest.Mocked<AssetLifecycleCascadeExecutorPort> = {
    loadOperation: jest.fn().mockResolvedValue({
      operationId: baseInput.operationId,
      nodeId: baseInput.nodeId,
      action: baseInput.action,
      stage: 'PENDING_CASCADE',
    }),
    recordGate: jest.fn().mockImplementation(() => {
      order.push('recordGate');
      return Promise.resolve();
    }),
    markUnlinkFinalized: jest.fn().mockImplementation(() => {
      order.push('markUnlinkFinalized');
      return Promise.resolve();
    }),
    markReconcileHold: jest.fn().mockImplementation((_id, err: string) => {
      order.push(`hold:${err}`);
      return Promise.resolve();
    }),
    markComplete: jest.fn().mockImplementation(() => {
      order.push('markComplete');
      return Promise.resolve();
    }),
    recordPreUnlinkAbort: jest.fn().mockImplementation(() => {
      order.push('recordPreUnlinkAbort');
      return Promise.resolve();
    }),
    applyAssetMutation: jest.fn().mockImplementation(() => {
      order.push('applyAssetMutation');
      return Promise.resolve({
        outcome: 'COMMIT',
        completionGateState: 'CLOSED',
      });
    }),
  };
  const fleet = {
    CloseEnrollmentGate: jest.fn().mockImplementation(() => {
      order.push('closeGate');
      return Promise.resolve(closeGateOk);
    }),
    UnlinkInstallation: jest.fn().mockImplementation(() => {
      order.push('unlink');
      return Promise.resolve({ completed: true });
    }),
    CompleteEnrollmentGate: jest.fn().mockImplementation(() => {
      order.push('completeGate');
      return Promise.resolve({ completed: true });
    }),
  };
  const state = new Map<string, unknown>();
  const ctx = {
    key: baseInput.operationId,
    run: <T>(_name: string, fn: () => T | Promise<T>) =>
      Promise.resolve().then(fn),
    serviceClient: () => fleet,
    set: (key: string, value: unknown) => state.set(key, value),
    get: (key: string) => Promise.resolve(state.get(key) ?? null),
  } as unknown as restate.ObjectContext;

  const workflow = new AssetLifecycleCascadeWorkflow(
    prepare as unknown as PrepareAgentUnlinkUseCase,
    finalize as unknown as FinalizeAgentUnlinkUseCase,
    bindings,
    unitOfWork,
    executor,
  );

  return { workflow, ctx, executor, fleet, finalize, bindings, order };
}

describe('AssetLifecycleCascadeWorkflow', () => {
  it('executes single-operationId coordinated cascade in order', async () => {
    const f = setup();
    await expect(f.workflow.run(f.ctx, baseInput)).resolves.toEqual({
      status: 'COMPLETED',
    });
    expect(f.order).toEqual([
      'closeGate',
      'recordGate',
      'unlink',
      'prepare',
      'finalize',
      'markUnlinkFinalized',
      'applyAssetMutation',
      'completeGate',
      'markComplete',
    ]);
    expect(f.fleet.CompleteEnrollmentGate).toHaveBeenCalledWith(
      expect.objectContaining({
        operation_id: baseInput.operationId,
        version: 7,
        state: 'CLOSED',
      }),
    );
  });

  it('aborts cleanly before unlink when Fleet gate snapshot shows a newer generation', async () => {
    const f = setup();
    f.fleet.CloseEnrollmentGate.mockResolvedValue({
      ...closeGateOk,
      active_binding: { installation_id: agentId, binding_id: gen2 },
    });

    await expect(f.workflow.run(f.ctx, baseInput)).resolves.toEqual({
      status: 'ABORTED',
      rejectionCode: 'BINDING_GENERATION_MISMATCH',
    });
    expect(f.fleet.UnlinkInstallation).not.toHaveBeenCalled();
    expect(f.finalize.execute).not.toHaveBeenCalled();
    expect(f.executor.recordPreUnlinkAbort).toHaveBeenCalled();
    expect(f.fleet.CompleteEnrollmentGate).toHaveBeenCalledWith(
      expect.objectContaining({ version: 7, state: 'OPEN' }),
    );
    expect(f.executor.markComplete).toHaveBeenCalled();
  });

  it('keeps Agent revoked and completes gate safely on post-unlink Asset precondition failure', async () => {
    const f = setup();
    f.executor.applyAssetMutation.mockResolvedValue({
      outcome: 'ABORT',
      completionGateState: 'OPEN',
      rejectionCode: 'ASSET_HAS_ACTIVE_QR',
    });

    await expect(f.workflow.run(f.ctx, baseInput)).resolves.toEqual({
      status: 'ABORTED',
      rejectionCode: 'ASSET_HAS_ACTIVE_QR',
    });
    expect(f.finalize.execute).toHaveBeenCalledTimes(1);
    expect(f.fleet.CompleteEnrollmentGate).toHaveBeenCalledWith(
      expect.objectContaining({ version: 7, state: 'OPEN' }),
    );
  });

  it('keeps gate closed in RECONCILE_HOLD when UnlinkInstallation times out or fails terminally', async () => {
    const f = setup();
    f.fleet.UnlinkInstallation.mockRejectedValueOnce(new Error('timeout'));

    await expect(f.workflow.run(f.ctx, baseInput)).rejects.toThrow('timeout');
    expect(f.executor.markReconcileHold).toHaveBeenCalledWith(
      baseInput.operationId,
      'FLEET_UNLINK_UNCERTAIN',
    );
    expect(f.fleet.CompleteEnrollmentGate).not.toHaveBeenCalled();

    const f2 = setup();
    f2.fleet.UnlinkInstallation.mockRejectedValueOnce(
      new restate.TerminalError('UNLINK_FAILED', { errorCode: 500 }),
    );
    await expect(f2.workflow.run(f2.ctx, baseInput)).resolves.toEqual({
      status: 'PENDING',
      operationId: baseInput.operationId,
      stage: 'RECONCILE_HOLD',
    });
    expect(f2.fleet.CompleteEnrollmentGate).not.toHaveBeenCalled();
  });

  it('resumes forward on operator retry from persisted gate and unlinkFinalized state', async () => {
    const f = setup();
    f.executor.loadOperation.mockResolvedValue({
      operationId: baseInput.operationId,
      nodeId: baseInput.nodeId,
      action: baseInput.action,
      stage: 'RECONCILE_HOLD',
      unlinkFinalized: true,
      gate: {
        nodeId: baseInput.nodeId,
        operationId: baseInput.operationId,
        version: 7,
        previousState: 'OPEN',
        activeBinding: { installationId: agentId, bindingId: gen1 },
      },
    });

    await expect(f.workflow.run(f.ctx, baseInput)).resolves.toEqual({
      status: 'COMPLETED',
    });
    expect(f.fleet.CloseEnrollmentGate).not.toHaveBeenCalled();
    expect(f.fleet.UnlinkInstallation).not.toHaveBeenCalled();
    expect(f.finalize.execute).not.toHaveBeenCalled();
    expect(f.executor.applyAssetMutation).toHaveBeenCalledTimes(1);
    expect(f.fleet.CompleteEnrollmentGate).toHaveBeenCalledWith(
      expect.objectContaining({ version: 7, state: 'CLOSED' }),
    );
  });
});

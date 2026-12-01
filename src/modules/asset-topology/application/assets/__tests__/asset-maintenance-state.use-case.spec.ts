/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- Jest call records and generic UoW callback use dynamic mock signatures. */

import type { AgentNodeEnrollmentGate } from '@modules/agent-management/contracts';
import { Asset } from '../../../domain/asset/asset';
import type { NodeLifecycleOperation } from '../../lifecycle/node-lifecycle-operation.port';
import type { NodeLifecycleOrchestrator } from '../../lifecycle/node-lifecycle-orchestrator';
import { ChangeAssetMaintenanceStateUseCase } from '../asset-maintenance-state.use-case';

type LifecycleInput = Parameters<NodeLifecycleOrchestrator['execute']>[0];

describe('ChangeAssetMaintenanceStateUseCase', () => {
  const context = {} as never;
  const actor = { type: 'user', id: 'admin-1' };

  const request = {
    assetId: 'asset-1' as never,
    targetState: 'MAINTENANCE' as const,
    source: { type: 'manual' as const },
  };

  const now = () => new Date('2026-10-20T00:00:00.000Z');

  let assets: { findById: jest.Mock; save: jest.Mock };
  let outbox: { append: jest.Mock };
  let unitOfWork: { run: jest.Mock };

  const bindings = { matchesActiveBindingForNode: jest.fn() };
  const placements = { findActiveByAsset: jest.fn() };
  const lifecycle = { execute: jest.fn() };

  function create() {
    return new ChangeAssetMaintenanceStateUseCase(
      assets as never,
      outbox as never,
      now,
      () => 'fact-1',
      lifecycle as never,
      {} as never,
      bindings as never,
      placements as never,
    );
  }

  beforeEach(() => {
    assets = {
      findById: jest.fn().mockResolvedValue(
        Asset.register({
          id: 'asset-1',
          name: 'Node 01',
          type: { id: 'type-node' },
        }),
      ),
      save: jest.fn().mockResolvedValue(2),
    };

    outbox = {
      append: jest.fn().mockResolvedValue(undefined),
    };

    unitOfWork = {
      run: jest.fn((callback) => callback(context)),
    };

    bindings.matchesActiveBindingForNode.mockResolvedValue(true);
    placements.findActiveByAsset.mockResolvedValue({
      id: 'placement',
    });

    lifecycle.execute.mockImplementation(async (input: LifecycleInput) => {
      const operationId = input.operationId ?? 'operation-1';

      const gate: AgentNodeEnrollmentGate = {
        nodeId: input.nodeId,
        operationId,
        version: 1,
        previousState: 'OPEN',
        activeBinding: null,
      };

      const operation: NodeLifecycleOperation = {
        operationId,
        nodeId: input.nodeId,
        action: input.action,
        actorId: input.actor.id,
        idempotencyHash: null,
        fingerprint: 'test-fingerprint',
        stage: 'CORE_CHANGE_PENDING',
        gate,
        createdAt: now(),
        updatedAt: now(),
        ...(input.maintenanceIntent
          ? { maintenanceIntent: input.maintenanceIntent }
          : {}),
      };

      await unitOfWork.run((ctx: never) =>
        input.change(ctx, operation, input.actor),
      );
    });
  });

  it('persists and audits the state transition atomically with actor and source', async () => {
    const useCase = create();

    await useCase.requestMaintenanceStateChange(request, actor);

    expect(assets.save.mock.calls[0][0].lifecycleState).toBe('MAINTENANCE');

    expect(assets.save).toHaveBeenCalledWith(
      assets.save.mock.calls[0][0],
      context,
    );

    expect(outbox.append.mock.calls[0][0]).toMatchObject({
      occurred_at: '2026-10-20T00:00:00.000Z',
      resource: {
        type: 'asset-topology.asset',
        id: 'asset-1',
        sequence: 2,
      },
      payload: {
        actor,
        action: 'asset_topology.asset.maintenance_state_changed.manual',
        changes: [
          {
            field: 'lifecycle_state',
            before: 'ACTIVE',
            after: 'MAINTENANCE',
          },
          {
            field: 'maintenance_state_change_source',
            after: 'manual',
          },
        ],
      },
    });

    expect(outbox.append.mock.calls[0][1]).toBe(context);
  });

  it('treats a repeated command as a retry-safe no-op without another Audit Fact', async () => {
    const asset = Asset.restore({
      id: 'asset-1',
      name: 'Node 01',
      assetTypeId: 'type-node',
      lifecycleState: 'MAINTENANCE',
    });

    assets.findById.mockResolvedValue(asset);

    const useCase = create();

    await useCase.requestMaintenanceStateChange(request, actor);

    expect(assets.save).not.toHaveBeenCalled();
    expect(outbox.append).not.toHaveBeenCalled();
  });

  it('rejects an unsynchronized generation without mutating the asset', async () => {
    bindings.matchesActiveBindingForNode.mockResolvedValue(false);

    await expect(
      create().requestMaintenanceStateChange(request, actor),
    ).rejects.toThrow('Fleet and Core binding generations must match');

    expect(assets.save).not.toHaveBeenCalled();
  });

  it('rejects a state change for an unknown Asset', async () => {
    assets.findById.mockResolvedValue(null);

    const useCase = create();

    await expect(
      useCase.requestMaintenanceStateChange(request, actor),
    ).rejects.toThrow('Asset was not found');

    expect(assets.save).not.toHaveBeenCalled();
    expect(outbox.append).not.toHaveBeenCalled();
  });
});

/* eslint-enable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return */

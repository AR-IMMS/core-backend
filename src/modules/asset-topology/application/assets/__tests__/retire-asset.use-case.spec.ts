/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- Jest call records and generic UoW callback use dynamic mock signatures. */
import { Asset } from '../../../domain/asset/asset';
import { RetireAssetUseCase } from '../retire-asset.use-case';

describe('RetireAssetUseCase', () => {
  const context = {} as never;
  type TestActor = {
    readonly type: string;
    readonly id: string;
    readonly context?: { readonly request_id?: string };
  };
  const actor: TestActor = { type: 'user', id: 'admin-1' };
  let asset: Asset;
  let assets: {
    findById: jest.Mock;
    save: jest.Mock;
    list: jest.Mock;
  };
  let placements: {
    findActiveByAsset: jest.Mock;
    findActiveByRackU: jest.Mock;
    listActiveByAssetIds: jest.Mock;
    listActiveAssetIdsByRack: jest.Mock;
    listHistoryByAsset: jest.Mock;
    save: jest.Mock;
    closeActive: jest.Mock;
  };
  let bindings: {
    matchesActiveBindingForNode: jest.Mock;
    hasActiveBindingForNode: jest.Mock;
  };
  let fleetActiveBinding: { installationId: string; bindingId: string } | null;
  let outbox: { append: jest.Mock };
  let unitOfWork: { run: jest.Mock };
  const lifecycle = {
    execute: jest.fn(
      async (input: {
        beforeChange?: (
          operation: {
            operationId: string;
            gate?: {
              activeBinding: {
                installationId: string;
                bindingId: string;
              } | null;
            };
          },
          actor: TestActor,
        ) => Promise<void> | void;
        change: (
          context: never,
          operation: { operationId: string },
          actor: TestActor,
        ) => Promise<unknown>;
      }) => {
        await input.beforeChange?.(
          {
            operationId: 'operation-1',
            gate: { activeBinding: fleetActiveBinding },
          },
          actor,
        );
        return unitOfWork.run((transactionContext: never) =>
          input.change(
            transactionContext,
            { operationId: 'operation-1' },
            actor,
          ),
        );
      },
    ),
  };

  beforeEach(() => {
    asset = Asset.register({
      id: 'asset-1',
      name: 'Node 01',
      type: { id: 'type-node' },
    });
    assets = {
      findById: jest.fn().mockResolvedValue(asset),
      save: jest.fn().mockResolvedValue(3),
      list: jest.fn(),
    };
    placements = {
      findActiveByAsset: jest.fn().mockResolvedValue(null),
      findActiveByRackU: jest.fn(),
      listActiveByAssetIds: jest.fn(),
      listActiveAssetIdsByRack: jest.fn(),
      listHistoryByAsset: jest.fn(),
      save: jest.fn(),
      closeActive: jest.fn(),
    };
    bindings = {
      matchesActiveBindingForNode: jest.fn(),
      hasActiveBindingForNode: jest.fn().mockResolvedValue(false),
    };
    fleetActiveBinding = null;
    outbox = { append: jest.fn().mockResolvedValue(undefined) };
    unitOfWork = { run: jest.fn((callback) => callback(context)) };
  });

  it('retires an unassigned, unbound ACTIVE Asset and appends one Audit Fact', async () => {
    const useCase = new RetireAssetUseCase(
      assets,
      placements,
      bindings,
      outbox,
      () => new Date('2026-11-08T00:00:00.000Z'),
      () => 'fact-1',
      lifecycle as never,
    );

    await useCase.execute('asset-1', actor);

    expect(assets.save).toHaveBeenCalledWith(
      expect.objectContaining({ lifecycleState: 'RETIRED' }),
      context,
    );
    expect(bindings.hasActiveBindingForNode).toHaveBeenCalledWith(
      'asset-1',
      context,
    );
    expect(outbox.append).toHaveBeenCalledTimes(1);
    expect(outbox.append.mock.calls[0][0]).toMatchObject({
      resource: { type: 'asset-topology.asset', id: 'asset-1', sequence: 3 },
      payload: {
        actor,
        action: 'asset_topology.asset.retired',
        changes: [
          { field: 'lifecycle_state', before: 'ACTIVE', after: 'RETIRED' },
        ],
      },
    });
  });

  it('rejects a placed Asset without unmapping it', async () => {
    placements.findActiveByAsset.mockResolvedValue({ assetId: 'asset-1' });
    const useCase = new RetireAssetUseCase(
      assets,
      placements,
      bindings,
      outbox,
      undefined,
      undefined,
      lifecycle as never,
    );

    await expect(useCase.execute('asset-1', actor)).rejects.toThrow(
      'Asset must be unmapped before retirement',
    );
    expect(assets.save).not.toHaveBeenCalled();
    expect(outbox.append).not.toHaveBeenCalled();
  });

  it('rejects an Asset with an active Agent binding without revoking it', async () => {
    bindings.hasActiveBindingForNode.mockResolvedValue(true);
    const useCase = new RetireAssetUseCase(
      assets,
      placements,
      bindings,
      outbox,
      undefined,
      undefined,
      lifecycle as never,
    );

    await expect(useCase.execute('asset-1', actor)).rejects.toThrow(
      'Asset has an active Agent binding',
    );
    expect(assets.save).not.toHaveBeenCalled();
    expect(outbox.append).not.toHaveBeenCalled();
  });

  it('rejects a Fleet binding returned atomically when closing the enrollment gate', async () => {
    fleetActiveBinding = {
      installationId: 'install-1',
      bindingId: 'binding-1',
    };
    const useCase = new RetireAssetUseCase(
      assets,
      placements,
      bindings,
      outbox,
      undefined,
      undefined,
      lifecycle as never,
    );

    await expect(useCase.execute('asset-1', actor)).rejects.toThrow(
      'Asset has an active Agent binding',
    );
    expect(unitOfWork.run).not.toHaveBeenCalled();
    expect(assets.save).not.toHaveBeenCalled();
  });

  it('rejects when Agent binding status cannot be determined', async () => {
    bindings.hasActiveBindingForNode.mockRejectedValue(
      new Error('binding store unavailable'),
    );
    const useCase = new RetireAssetUseCase(
      assets,
      placements,
      bindings,
      outbox,
      undefined,
      undefined,
      lifecycle as never,
    );

    await expect(useCase.execute('asset-1', actor)).rejects.toThrow(
      'binding store unavailable',
    );
    expect(assets.save).not.toHaveBeenCalled();
    expect(outbox.append).not.toHaveBeenCalled();
  });

  it('treats a repeated retirement as a no-op without another Audit Fact', async () => {
    asset = Asset.restore({
      id: asset.id,
      name: asset.name,
      assetTypeId: asset.assetTypeId,
      lifecycleState: 'RETIRED',
    });
    assets.findById.mockResolvedValue(asset);
    const useCase = new RetireAssetUseCase(
      assets,
      placements,
      bindings,
      outbox,
      undefined,
      undefined,
      lifecycle as never,
    );

    await expect(useCase.execute('asset-1', actor)).resolves.toBeUndefined();
    expect(assets.save).not.toHaveBeenCalled();
    expect(bindings.hasActiveBindingForNode).not.toHaveBeenCalled();
    expect(outbox.append).not.toHaveBeenCalled();
  });

  it('rejects persistence errors before appending an Audit Fact', async () => {
    assets.save.mockRejectedValue(new Error('write failed'));
    const useCase = new RetireAssetUseCase(
      assets,
      placements,
      bindings,
      outbox,
      undefined,
      undefined,
      lifecycle as never,
    );

    await expect(useCase.execute('asset-1', actor)).rejects.toThrow(
      'write failed',
    );
    expect(outbox.append).not.toHaveBeenCalled();
  });

  it('bypasses Fleet gate via Fast-Path and cascades unlink when active Fleet Agent is present', async () => {
    const cascade = {
      isCascadeUnlinkAvailable: jest.fn().mockReturnValue(true),
      executeCascade: jest.fn().mockResolvedValue({ status: 'COMPLETED' }),
    };
    const operations = {
      findPending: jest.fn().mockResolvedValue({ items: [], hasMore: false }),
      begin: jest.fn().mockResolvedValue({
        created: true,
        operation: {
          operationId: 'op-retire-1',
          nodeId: 'asset-1',
          action: 'RETIRE',
          stage: 'PENDING_CASCADE',
        },
      }),
      findById: jest.fn(),
    };
    const closeEnrollmentGate = jest.fn();
    const cascadeUseCase = new RetireAssetUseCase(
      assets,
      placements,
      {
        ...bindings,
        findActiveBindingForNode: jest.fn().mockResolvedValue(null),
      },
      outbox,
      () => new Date('2026-11-08T00:00:00.000Z'),
      () => 'op-retire-1',
      { execute: closeEnrollmentGate } as never,
      unitOfWork,
      operations as never,
      cascade,
    );

    await cascadeUseCase.execute('asset-1', actor);
    expect(closeEnrollmentGate).not.toHaveBeenCalled();
    expect(operations.begin).not.toHaveBeenCalled();
    expect(assets.save).toHaveBeenCalledWith(
      expect.objectContaining({ lifecycleState: 'RETIRED' }),
      context,
    );

    const linkedAsset = Asset.restore({
      id: 'asset-1',
      name: 'Node 01',
      assetTypeId: 'type-node',
      lifecycleState: 'ACTIVE',
      agentId: 'agent-1',
    });
    assets.findById.mockResolvedValue(linkedAsset);
    const linkedUseCase = new RetireAssetUseCase(
      assets,
      placements,
      {
        ...bindings,
        findActiveBindingForNode: jest.fn().mockResolvedValue({
          bindingId: 'fleet:inv-1',
          invitationId: 'inv-1',
          installationId: 'agent-1',
          fleetBindingId: 'gen-1',
          source: 'fleet',
        }),
      },
      outbox,
      () => new Date('2026-11-08T00:00:00.000Z'),
      () => 'op-retire-2',
      { execute: closeEnrollmentGate } as never,
      unitOfWork,
      operations as never,
      cascade,
    );

    await linkedUseCase.execute('asset-1', actor);
    expect(operations.begin).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'RETIRE',
        initialStage: 'PENDING_CASCADE',
      }),
    );
    expect(cascade.executeCascade).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: 'op-retire-1',
        action: 'RETIRE',
      }),
    );
  });
});

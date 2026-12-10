import { ASSET_AGENT_PROJECTION_MIGRATION } from '../asset-agent-projection.migration';

describe('ASSET_AGENT_PROJECTION_MIGRATION', () => {
  it('creates partial projection indexes and backfills active Fleet-managed bindings', async () => {
    const createIndex = jest.fn().mockResolvedValue('index');
    const updateMany = jest
      .fn()
      .mockResolvedValue({ matchedCount: 2, modifiedCount: 2 });
    const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
    const activeBindings = [
      {
        bindingId: 'fleet:inv-1',
        nodeId: 'asset-1',
        installationId: 'agent-1',
        fleetBindingId: 'gen-1',
        status: 'active',
        source: 'fleet',
      },
      {
        bindingId: 'fleet:inv-legacy-gen',
        nodeId: 'asset-2',
        installationId: 'agent-2',
        status: 'active',
        source: 'fleet',
      },
    ];
    const assetsCollection = { createIndex, updateMany, updateOne };
    const bindingsCollection = {
      find: jest.fn(() => ({
        toArray: jest.fn().mockResolvedValue(activeBindings),
      })),
    };
    const warnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);

    const connection = {
      db: {
        collection: (name: string) =>
          name === 'asset_topology_assets'
            ? assetsCollection
            : bindingsCollection,
      },
    };

    try {
      await ASSET_AGENT_PROJECTION_MIGRATION.up(connection as never);

      expect(createIndex).toHaveBeenCalledWith(
        { agentId: 1 },
        expect.objectContaining({
          unique: true,
          name: 'uq_asset_topology_asset_agent_id',
          partialFilterExpression: { agentId: { $type: 'string' } },
        }),
      );
      expect(createIndex).toHaveBeenCalledWith(
        { agentBindingGeneration: 1 },
        expect.objectContaining({
          name: 'ix_asset_topology_asset_binding_generation',
        }),
      );
      expect(updateMany).toHaveBeenCalledWith(
        { agentBindingRevision: { $exists: false } },
        { $set: { agentBindingRevision: 0 } },
      );
      expect(updateOne).toHaveBeenCalledTimes(1);
      expect(updateOne).toHaveBeenCalledWith(
        {
          id: 'asset-1',
          $or: [
            { agentId: { $exists: false } },
            { agentBindingGeneration: { $ne: 'gen-1' } },
          ],
        },
        {
          $set: {
            agentId: 'agent-1',
            agentBindingGeneration: 'gen-1',
          },
          $inc: { agentBindingRevision: 1 },
        },
      );
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });
});

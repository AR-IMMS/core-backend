import { NODE_LIFECYCLE_CASCADE_STAGES_MIGRATION } from '../node-lifecycle-cascade-stages.migration';

describe('NODE_LIFECYCLE_CASCADE_STAGES_MIGRATION', () => {
  it('recreates pending lifecycle node index with PENDING_CASCADE and RECONCILE_HOLD', async () => {
    const dropIndex = jest.fn().mockResolvedValue(undefined);
    const createIndex = jest.fn().mockResolvedValue('index');
    const connection = {
      db: { collection: () => ({ dropIndex, createIndex }) },
    };

    await NODE_LIFECYCLE_CASCADE_STAGES_MIGRATION.up(connection as never);

    expect(dropIndex).toHaveBeenCalledWith(
      'uq_asset_topology_pending_lifecycle_node',
    );
    expect(createIndex).toHaveBeenCalledWith(
      { nodeId: 1 },
      expect.objectContaining({
        unique: true,
        name: 'uq_asset_topology_pending_lifecycle_node',
        partialFilterExpression: {
          stage: {
            $in: [
              'GATE_CLOSE_PENDING',
              'PENDING_CASCADE',
              'RECONCILE_HOLD',
              'CORE_CHANGE_PENDING',
              'COMMIT_PENDING_GATE_FINALIZE',
              'ABORT_PENDING_GATE_RESTORE',
            ],
          },
        },
      }),
    );
  });
});

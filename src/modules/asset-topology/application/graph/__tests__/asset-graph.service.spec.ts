import type {
  OutboxWriterPort,
  UnitOfWorkContext,
  UnitOfWorkPort,
} from '@platform/events';
import type {
  AssetGraphReadDataset,
  AssetGraphStorePort,
  StoredGraphRelation,
} from '../asset-graph-store.port';
import { AssetGraphService } from '../asset-graph.service';
import {
  AssetGraphNodeNotFoundError,
  AssetGraphValidationError,
} from '../asset-graph.errors';

const FIXED_NOW = new Date('2026-12-12T10:00:00.000Z');
const DUMMY_CONTEXT = {} as UnitOfWorkContext;

function sampleDataset(): AssetGraphReadDataset {
  return {
    sites: [{ id: 'site-dc-main', name: 'DC Main' }],
    rooms: [
      {
        id: 'room-hall-a',
        name: 'Hall A',
        siteId: 'site-dc-main',
        status: 'ACTIVE',
      },
    ],
    racks: [
      {
        id: 'rack-a1',
        name: 'Rack A1',
        uCapacity: 42,
        status: 'ACTIVE',
        roomId: 'room-hall-a',
      },
    ],
    assets: [
      {
        id: 'pdu-rack-a1',
        name: 'PDU Rack A1',
        assetTypeId: 'type-pdu',
        lifecycleState: 'ACTIVE',
        agentId: null,
        rackId: 'rack-a1',
        uPosition: 1,
      },
      {
        id: 'node-host-win01',
        name: 'DESKTOP-HHD59JA',
        assetTypeId: 'type-node',
        lifecycleState: 'ACTIVE',
        agentId: null,
        rackId: 'rack-a1',
        uPosition: 4,
        labels: { hostname: 'DESKTOP-HHD59JA' },
      },
      {
        id: 'node-sim-02',
        name: 'node-sim-02',
        assetTypeId: 'type-node',
        lifecycleState: 'ACTIVE',
        agentId: null,
        rackId: 'rack-a1',
        uPosition: 8,
      },
    ],
    workloads: [
      {
        id: 'edge-gateway',
        name: 'edge-gateway',
        serviceName: 'edge-gateway',
        containerName: 'ar-imms-edge-gateway',
        hostAssetId: 'node-host-win01',
        status: 'ACTIVE',
      },
      {
        id: 'edge-worker',
        name: 'edge-worker',
        serviceName: 'edge-worker',
        containerName: 'ar-imms-edge-worker',
        hostAssetId: 'node-sim-02',
        status: 'ACTIVE',
      },
    ],
    relations: [
      {
        id: 'rel-1',
        srcRef: 'rack:rack-a1',
        dstRef: 'asset:pdu-rack-a1',
        kind: 'powered_by',
        weight: 1,
        createdAt: FIXED_NOW,
        auditSequence: 1,
      },
      {
        id: 'rel-2',
        srcRef: 'asset:node-host-win01',
        dstRef: 'asset:pdu-rack-a1',
        kind: 'powered_by',
        weight: 1,
        createdAt: FIXED_NOW,
        auditSequence: 1,
      },
      {
        id: 'rel-3',
        srcRef: 'asset:node-sim-02',
        dstRef: 'asset:pdu-rack-a1',
        kind: 'powered_by',
        weight: 1,
        createdAt: FIXED_NOW,
        auditSequence: 1,
      },
      {
        id: 'rel-4',
        srcRef: 'workload:edge-gateway',
        dstRef: 'workload:edge-worker',
        kind: 'depends_on',
        weight: 1,
        createdAt: FIXED_NOW,
        auditSequence: 1,
      },
    ],
  };
}

function createService(dataset = sampleDataset()) {
  const createRelationMock = jest
    .fn()
    .mockImplementation(
      (input: Parameters<AssetGraphStorePort['createRelation']>[0]) =>
        Promise.resolve({
          ...input,
          auditSequence: 1,
        } satisfies StoredGraphRelation),
    );
  const store: jest.Mocked<AssetGraphStorePort> = {
    loadDataset: jest.fn().mockResolvedValue(dataset),
    findRelationById: jest.fn().mockResolvedValue(null),
    findRelationByIdempotencyKey: jest.fn().mockResolvedValue(null),
    createRelation: createRelationMock,
    deleteRelationById: jest.fn().mockResolvedValue(null),
  };
  const unitOfWork: UnitOfWorkPort = {
    run: jest.fn((op) => op(DUMMY_CONTEXT)),
  };
  const appendMock = jest.fn().mockResolvedValue(undefined);
  const outbox: jest.Mocked<OutboxWriterPort> = {
    append: appendMock,
  };
  let seq = 0;
  const service = new AssetGraphService(
    store,
    unitOfWork,
    outbox,
    () => FIXED_NOW,
    () => `id-${++seq}`,
  );
  return { service, createRelationMock, appendMock };
}

describe('AssetGraphService', () => {
  it('builds a deterministic snapshot and hash graph_version', async () => {
    const { service } = createService();
    const first = await service.getSnapshot();
    const second = await service.getSnapshot();

    expect(first.graph_version).toMatch(/^agv1_[a-f0-9]{16}$/);
    expect(first.graph_version).toBe(second.graph_version);
    expect(first.node_count).toBe(8);
    expect(first.edge_count).toBe(11);
  });

  it('computes blast radius across powered_by, contains, and runs_on edges', async () => {
    const { service } = createService();
    const blast = await service.computeBlastRadius('asset:pdu-rack-a1', 2);

    expect(blast).not.toBeNull();
    expect(blast!.impacted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          asset_ref: 'rack:rack-a1',
          distance: 1,
          path_edge_kinds: ['powered_by'],
        }),
        expect.objectContaining({
          asset_ref: 'asset:node-host-win01',
          distance: 1,
        }),
        expect.objectContaining({
          asset_ref: 'workload:edge-gateway',
          distance: 2,
        }),
        expect.objectContaining({
          asset_ref: 'workload:edge-worker',
          distance: 2,
        }),
      ]),
    );
  });

  it('links known telemetry hints deterministically and leaves unknown targets UNRESOLVED', async () => {
    const { service } = createService();

    const byService = await service.resolveTelemetryTarget({
      service_name: 'edge-worker',
    });
    expect(byService).toMatchObject({
      link_status: 'LINKED',
      asset_ref: 'workload:edge-worker',
      match_reason: 'workload_service',
    });

    const byHost = await service.resolveTelemetryTarget({
      host_name: 'DESKTOP-HHD59JA',
    });
    expect(byHost).toMatchObject({
      link_status: 'LINKED',
      asset_ref: 'asset:node-host-win01',
      match_reason: 'asset_hostname_or_label',
    });

    const unknown = await service.resolveTelemetryTarget({
      host_name: 'ghost-node-99',
    });
    expect(unknown).toMatchObject({
      link_status: 'UNRESOLVED',
      asset_ref: null,
      match_reason: null,
    });
  });

  it('validates self-references and missing nodes when creating relations', async () => {
    const { service, createRelationMock, appendMock } = createService();

    await expect(
      service.createRelation(
        {
          srcRef: 'asset:pdu-rack-a1',
          dstRef: 'asset:pdu-rack-a1',
          kind: 'depends_on',
        },
        { type: 'human', id: 'user-1' },
      ),
    ).rejects.toBeInstanceOf(AssetGraphValidationError);

    await expect(
      service.createRelation(
        {
          srcRef: 'asset:missing',
          dstRef: 'asset:pdu-rack-a1',
          kind: 'powered_by',
        },
        { type: 'human', id: 'user-1' },
      ),
    ).rejects.toBeInstanceOf(AssetGraphNodeNotFoundError);

    const created = await service.createRelation(
      {
        srcRef: 'asset:node-sim-02',
        dstRef: 'asset:node-host-win01',
        kind: 'depends_on',
      },
      { type: 'human', id: 'user-1' },
    );
    expect(created.id).toBe('rel-id-1');
    expect(createRelationMock).toHaveBeenCalledTimes(1);
    expect(appendMock).toHaveBeenCalledTimes(1);
  });

  it('computes undirected graph distance and upward location scope', async () => {
    const { service } = createService();

    await expect(
      service.computeUndirectedDistance(
        'workload:edge-gateway',
        'workload:edge-gateway',
        2,
      ),
    ).resolves.toBe(0);
    await expect(
      service.computeUndirectedDistance(
        'workload:edge-gateway',
        'workload:edge-worker',
        2,
      ),
    ).resolves.toBe(1);
    await expect(
      service.computeUndirectedDistance(
        'workload:edge-worker',
        'asset:pdu-rack-a1',
        2,
      ),
    ).resolves.toBe(2);
    await expect(
      service.computeUndirectedDistance(
        'workload:edge-worker',
        'site:site-dc-main',
        2,
      ),
    ).resolves.toBeNull();

    await expect(
      service.resolveLocationScope('workload:edge-worker'),
    ).resolves.toEqual({
      site_id: 'site-dc-main',
      room_id: 'room-hall-a',
    });
  });
});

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

  it('resolves canonical refs and friendly names in a single snapshot scan', async () => {
    const { service } = createService();
    const getSnapshotSpy = jest.spyOn(service, 'getSnapshot');

    const byRackRef = await service.resolveAndComputeBlastRadius(
      'rack:rack-a1',
      2,
    );
    expect(byRackRef?.root_asset_ref).toBe('rack:rack-a1');
    expect(getSnapshotSpy).toHaveBeenCalledTimes(1);

    const byNodePrefix = await service.resolveAndComputeBlastRadius(
      'node:node-host-win01',
      1,
    );
    expect(byNodePrefix?.root_asset_ref).toBe('asset:node-host-win01');
    expect(getSnapshotSpy).toHaveBeenCalledTimes(2);

    const byHostName = await service.resolveAndComputeBlastRadius(
      'desktop-hhd59ja',
      1,
    );
    expect(byHostName?.root_asset_ref).toBe('asset:node-host-win01');
    expect(getSnapshotSpy).toHaveBeenCalledTimes(3);

    const byUniqueSubstring = await service.resolveAndComputeBlastRadius(
      'pdu rack',
      1,
    );
    expect(byUniqueSubstring?.root_asset_ref).toBe('asset:pdu-rack-a1');
    expect(getSnapshotSpy).toHaveBeenCalledTimes(4);

    await expect(
      service.resolveAndComputeBlastRadius('ghost-node', 2),
    ).resolves.toBeNull();
    await expect(
      service.resolveAndComputeBlastRadius('   ', 2),
    ).resolves.toBeNull();
    // Ambiguous substring matching both edge-gateway and edge-worker
    await expect(
      service.resolveAndComputeBlastRadius('edge-', 2),
    ).resolves.toBeNull();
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

  it('resolves node_id to NODE asset without overshadowing node-scoped workloads and ignores RETIRED nodes', async () => {
    const dataset = sampleDataset();
    const multiNodeDataset: AssetGraphReadDataset = {
      ...dataset,
      assets: [
        ...dataset.assets,
        {
          id: 'node-retired-01',
          name: 'retired-node',
          assetTypeId: 'type-node',
          lifecycleState: 'RETIRED',
          agentId: null,
          rackId: 'rack-a1',
          uPosition: 10,
        },
      ],
      workloads: [
        ...dataset.workloads,
        {
          id: 'edge-worker-node1',
          name: 'edge-worker',
          serviceName: 'edge-worker',
          containerName: 'ar-imms-edge-worker',
          hostAssetId: 'node-host-win01',
          status: 'ACTIVE',
        },
        {
          id: 'edge-inactive',
          name: 'edge-inactive',
          serviceName: 'edge-inactive',
          containerName: 'ar-imms-edge-inactive',
          hostAssetId: 'node-host-win01',
          status: 'INACTIVE',
        },
      ],
    };
    const { service } = createService(multiNodeDataset);

    const nodeOnly = await service.resolveTelemetryTarget({
      node_id: 'node-host-win01',
    });
    expect(nodeOnly).toMatchObject({
      link_status: 'LINKED',
      asset_ref: 'asset:node-host-win01',
      match_reason: 'node_id',
    });

    const nodeAndService = await service.resolveTelemetryTarget({
      service_name: 'edge-worker',
      node_id: 'node-host-win01',
    });
    expect(nodeAndService).toMatchObject({
      link_status: 'LINKED',
      asset_ref: 'workload:edge-worker-node1',
      match_reason: 'workload_service',
    });

    const node2Service = await service.resolveTelemetryTarget({
      service_name: 'edge-worker',
      node_id: 'node-sim-02',
    });
    expect(node2Service).toMatchObject({
      link_status: 'LINKED',
      asset_ref: 'workload:edge-worker',
      match_reason: 'workload_service',
    });

    const serviceMissingOnNodeFallsBackToNode =
      await service.resolveTelemetryTarget({
        service_name: 'edge-gateway',
        node_id: 'node-sim-02',
      });
    expect(serviceMissingOnNodeFallsBackToNode).toMatchObject({
      link_status: 'LINKED',
      asset_ref: 'asset:node-sim-02',
      match_reason: 'node_id',
    });

    const retiredNode = await service.resolveTelemetryTarget({
      node_id: 'node-retired-01',
    });
    expect(retiredNode).toMatchObject({
      link_status: 'UNRESOLVED',
      asset_ref: null,
      match_reason: null,
    });

    const nonNodeAsset = await service.resolveTelemetryTarget({
      node_id: 'pdu-rack-a1',
    });
    expect(nonNodeAsset).toMatchObject({
      link_status: 'UNRESOLVED',
      asset_ref: null,
      match_reason: null,
    });

    const containerScoped = await service.resolveTelemetryTarget({
      container_name: 'ar-imms-edge-worker',
      node_id: 'node-host-win01',
    });
    expect(containerScoped).toMatchObject({
      link_status: 'LINKED',
      asset_ref: 'workload:edge-worker-node1',
      match_reason: 'container_to_workload',
    });

    const inactiveWorkloadFallback = await service.resolveTelemetryTarget({
      service_name: 'edge-inactive',
      node_id: 'node-host-win01',
    });
    expect(inactiveWorkloadFallback).toMatchObject({
      link_status: 'LINKED',
      asset_ref: 'asset:node-host-win01',
      match_reason: 'node_id',
      target_lifecycle_state: 'ACTIVE',
    });
  });

  it('reports target_lifecycle_state MAINTENANCE for MAINTENANCE nodes and their workloads', async () => {
    const base = sampleDataset();
    const dataset: AssetGraphReadDataset = {
      ...base,
      assets: [
        ...base.assets,
        {
          id: 'node-maint-01',
          name: 'node-maint-01',
          assetTypeId: 'type-node',
          lifecycleState: 'MAINTENANCE',
          agentId: null,
          rackId: 'rack-a1',
          uPosition: 12,
        },
      ],
      workloads: [
        ...base.workloads,
        {
          id: 'edge-worker-maint',
          name: 'edge-worker-maint',
          serviceName: 'edge-worker-maint',
          containerName: 'ar-imms-edge-worker-maint',
          hostAssetId: 'node-maint-01',
          status: 'ACTIVE',
        },
      ],
    };
    const { service } = createService(dataset);

    const maintNode = await service.resolveTelemetryTarget({
      node_id: 'node-maint-01',
    });
    expect(maintNode).toMatchObject({
      link_status: 'LINKED',
      asset_ref: 'asset:node-maint-01',
      match_reason: 'node_id',
      target_lifecycle_state: 'MAINTENANCE',
    });

    const maintWorkload = await service.resolveTelemetryTarget({
      service_name: 'edge-worker-maint',
      node_id: 'node-maint-01',
    });
    expect(maintWorkload).toMatchObject({
      link_status: 'LINKED',
      asset_ref: 'workload:edge-worker-maint',
      match_reason: 'workload_service',
      target_lifecycle_state: 'MAINTENANCE',
    });

    const activeWorkload = await service.resolveTelemetryTarget({
      service_name: 'edge-worker',
      node_id: 'node-sim-02',
    });
    expect(activeWorkload).toMatchObject({
      link_status: 'LINKED',
      asset_ref: 'workload:edge-worker',
      target_lifecycle_state: 'ACTIVE',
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
      rack_id: 'rack-a1',
      asset_id: 'node-sim-02',
    });
  });

  it('computes directed causal distance without over-grouping sibling nodes or workloads', async () => {
    const base = sampleDataset();
    const dataset: AssetGraphReadDataset = {
      ...base,
      workloads: [
        ...base.workloads,
        {
          id: 'edge-auth',
          name: 'edge-auth',
          serviceName: 'edge-auth',
          containerName: 'ar-imms-edge-auth',
          hostAssetId: 'node-host-win01',
          status: 'ACTIVE',
        },
      ],
    };
    const { service } = createService(dataset);
    const snapshot = await service.getSnapshot();

    // node -> workload (1 hop), worker -> gateway (1 hop), pdu -> node (1 hop), pdu -> workload (2 hops)
    await expect(
      service.computeCausalDistance(
        'asset:node-host-win01',
        'workload:edge-gateway',
        2,
        snapshot,
      ),
    ).resolves.toBe(1);
    // Out-of-order reverse direction: workload alerts first, host node alerts second
    await expect(
      service.computeCausalDistance(
        'workload:edge-gateway',
        'asset:node-host-win01',
        2,
        snapshot,
      ),
    ).resolves.toBe(1);
    // Failing rack bridge: rack -> node-host-win01 and node-sim-02 -> rack
    await expect(
      service.computeCausalDistance(
        'rack:rack-a1',
        'asset:node-host-win01',
        2,
        snapshot,
      ),
    ).resolves.toBe(1);
    await expect(
      service.computeCausalDistance(
        'asset:node-sim-02',
        'rack:rack-a1',
        2,
        snapshot,
      ),
    ).resolves.toBe(1);
    await expect(
      service.computeCausalDistance(
        'workload:edge-worker',
        'workload:edge-gateway',
        2,
        snapshot,
      ),
    ).resolves.toBe(1);
    await expect(
      service.computeCausalDistance(
        'asset:pdu-rack-a1',
        'workload:edge-worker',
        2,
        snapshot,
      ),
    ).resolves.toBe(2);

    // Sibling nodes sharing the same rack and PDU MUST NOT group when rack/PDU has no alert
    await expect(
      service.computeCausalDistance(
        'asset:node-host-win01',
        'asset:node-sim-02',
        2,
        snapshot,
      ),
    ).resolves.toBeNull();

    // Independent workloads on the same node MUST NOT group when the node has no alert
    await expect(
      service.computeCausalDistance(
        'workload:edge-gateway',
        'workload:edge-auth',
        2,
        snapshot,
      ),
    ).resolves.toBeNull();
  });

  it('assigns independent correlation_scope_key per rack and merges cross-rack dependencies', async () => {
    const base = sampleDataset();
    const multiRackDataset: AssetGraphReadDataset = {
      ...base,
      racks: [
        ...base.racks,
        {
          id: 'rack-b1',
          name: 'Rack B1',
          uCapacity: 42,
          status: 'ACTIVE',
          roomId: 'room-hall-a',
        },
      ],
      assets: [
        ...base.assets,
        {
          id: 'node-rack-b',
          name: 'node-rack-b',
          assetTypeId: 'type-node',
          lifecycleState: 'ACTIVE',
          agentId: null,
          rackId: 'rack-b1',
          uPosition: 1,
        },
      ],
    };

    const { service } = createService(multiRackDataset);
    const rackA = await service.resolveTelemetryTarget({
      node_id: 'node-host-win01',
    });
    const rackB = await service.resolveTelemetryTarget({
      node_id: 'node-rack-b',
    });
    expect(
      rackA.link_status === 'LINKED' && rackA.correlation_scope_key,
    ).toBeTruthy();
    expect(
      rackB.link_status === 'LINKED' && rackB.correlation_scope_key,
    ).toBeTruthy();
    if (rackA.link_status === 'LINKED' && rackB.link_status === 'LINKED') {
      expect(rackA.correlation_scope_key).not.toBe(rackB.correlation_scope_key);
    }

    // Add a cross-rack depends_on edge from node-rack-b -> node-host-win01
    const connectedDataset: AssetGraphReadDataset = {
      ...multiRackDataset,
      relations: [
        ...multiRackDataset.relations,
        {
          id: 'rel-cross-rack',
          srcRef: 'asset:node-rack-b',
          dstRef: 'asset:node-host-win01',
          kind: 'depends_on',
          weight: 1,
          createdAt: FIXED_NOW,
          auditSequence: 1,
        },
      ],
    };
    const { service: connectedSvc } = createService(connectedDataset);
    const connA = await connectedSvc.resolveTelemetryTarget({
      node_id: 'node-host-win01',
    });
    const connB = await connectedSvc.resolveTelemetryTarget({
      node_id: 'node-rack-b',
    });
    if (connA.link_status === 'LINKED' && connB.link_status === 'LINKED') {
      expect(connA.correlation_scope_key).toBe(connB.correlation_scope_key);
    }
  });

  it('resolves rack_id alongside site_id and room_id in resolveLocationScope and resolveTelemetryTarget', async () => {
    const { service } = createService();

    const scope = await service.resolveLocationScope('workload:edge-worker');
    expect(scope).toEqual({
      site_id: 'site-dc-main',
      room_id: 'room-hall-a',
      rack_id: 'rack-a1',
      asset_id: 'node-sim-02',
    });

    const missingScope = await service.resolveLocationScope('asset:missing');
    expect(missingScope).toEqual({
      site_id: null,
      room_id: null,
      rack_id: null,
      asset_id: null,
    });

    const resolved = await service.resolveTelemetryTarget({
      node_id: 'node-host-win01',
    });
    expect(resolved).toMatchObject({
      link_status: 'LINKED',
      asset_ref: 'asset:node-host-win01',
      location_scope: {
        site_id: 'site-dc-main',
        room_id: 'room-hall-a',
        rack_id: 'rack-a1',
        asset_id: 'node-host-win01',
      },
    });
  });
});

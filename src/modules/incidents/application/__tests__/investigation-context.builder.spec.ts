import type {
  AssetGraphNode,
  AssetGraphQueriesPort,
  AssetGraphSnapshot,
  AssetRef,
} from '@modules/asset-topology';
import type { IncidentRecord } from '../../domain/incident';
import type { IncidentStorePort } from '../incident-store.port';
import { InvestigationContextBuilder } from '../investigation-context.builder';

describe('InvestigationContextBuilder', () => {
  it('builds depth-2 bounded subgraph (<=50 assets), maps real telemetry labels without guessing, and sets 15m pre-alert window', async () => {
    const nodes: AssetGraphNode[] = [
      {
        ref: 'workload:edge-gateway',
        kind: 'workload',
        id: 'edge-gateway',
        name: 'edge-gateway',
        status: 'ACTIVE',
        asset_type: 'WORKLOAD',
        labels: { service_name: 'edge-gateway', container_name: 'edge-gw' },
      },
      {
        ref: 'workload:edge-worker',
        kind: 'workload',
        id: 'edge-worker',
        name: 'edge-worker',
        status: 'ACTIVE',
        asset_type: 'WORKLOAD',
        labels: { service_name: 'edge-worker' },
      },
      {
        ref: 'asset:node-host-win01',
        kind: 'asset',
        id: 'node-host-win01',
        name: 'DESKTOP-HHD59JA',
        status: 'ACTIVE',
        asset_type: 'NODE',
        labels: { node_id: 'node-win01', hostname: 'DESKTOP-HHD59JA' },
      },
      {
        ref: 'asset:unmapped-pdu',
        kind: 'asset',
        id: 'unmapped-pdu',
        name: 'PDU-A1',
        status: 'ACTIVE',
        asset_type: 'PDU',
        labels: {},
      },
    ];

    // Add 60 extra workloads connected at depth 1/2 to verify hard 50-node bound
    const edges: AssetGraphSnapshot['edges'][number][] = [
      {
        id: 'e1',
        kind: 'depends_on',
        src_ref: 'workload:edge-gateway',
        dst_ref: 'workload:edge-worker',
        weight: 1,
        source: 'explicit',
      },
      {
        id: 'e2',
        kind: 'runs_on',
        src_ref: 'workload:edge-worker',
        dst_ref: 'asset:node-host-win01',
        weight: 1,
        source: 'derived',
      },
      {
        id: 'e3',
        kind: 'powered_by',
        src_ref: 'asset:node-host-win01',
        dst_ref: 'asset:unmapped-pdu',
        weight: 0.5,
        source: 'explicit',
      },
    ];
    for (let i = 0; i < 60; i++) {
      const ref = `workload:fanout-${String(i).padStart(2, '0')}` as AssetRef;
      nodes.push({
        ref,
        kind: 'workload',
        id: `fanout-${i}`,
        name: `fanout-${i}`,
        status: 'ACTIVE',
        asset_type: 'WORKLOAD',
        labels: { service_name: `fanout-${i}` },
      });
      edges.push({
        id: `ef-${i}`,
        kind: 'depends_on',
        src_ref: 'workload:edge-worker',
        dst_ref: ref,
        weight: 1,
        source: 'explicit',
      });
    }

    const incident: IncidentRecord = {
      incidentId: 'inc-ctx-1',
      title: 'Gateway 5xx',
      status: 'INVESTIGATING',
      severity: 'CRITICAL',
      derivedSeverity: 'CRITICAL',
      severityOverridden: false,
      siteId: 'site-dc-main',
      roomId: 'room-hall-a',
      rootAssetRef: 'workload:edge-gateway',
      assetRefs: ['workload:edge-gateway', 'asset:unmapped-pdu'],
      targetKeys: ['rule-1::edge-gateway'],
      alerts: [
        {
          alertId: 'a1',
          fingerprint: 'fp1',
          ruleUid: 'gateway-5xx',
          signalClass: 'metric',
          assetRef: 'workload:edge-gateway',
          linkStatus: 'LINKED',
          severity: 'CRITICAL',
          status: 'firing',
          startsAt: new Date('2026-12-12T10:00:00.000Z'),
          endsAt: null,
          lastSeenAt: new Date('2026-12-12T10:02:00.000Z'),
          occurrenceCount: 1,
          labels: {},
        },
      ],
      investigations: [],
      investigationRuns: [],
      maintenanceActivityIds: [],
      ticketId: null,
      recoveryObserved: false,
      dismissReason: null,
      resolutionSummary: null,
      closureNote: null,
      openedAt: new Date('2026-12-12T10:00:05.000Z'),
      lastAlertAt: new Date('2026-12-12T10:02:00.000Z'),
      updatedAt: new Date('2026-12-12T10:02:00.000Z'),
      auditSequence: 1,
    };

    const store = {
      findById: jest.fn().mockResolvedValue(incident),
    } as unknown as IncidentStorePort;
    const graph = {
      getSnapshot: jest.fn().mockResolvedValue({
        graph_version: 'agv1_ctx',
        generated_at: '2026-12-12T10:00:00Z',
        node_count: nodes.length,
        edge_count: edges.length,
        nodes,
        edges,
      }),
      computeBlastRadius: jest.fn().mockResolvedValue({
        root_asset_ref: 'workload:edge-gateway',
        graph_version: 'agv1_ctx',
        max_depth: 2,
        impacted: [],
      }),
    } as unknown as AssetGraphQueriesPort;

    const builder = new InvestigationContextBuilder(store, graph);
    const ctx = await builder.build(
      'inc-ctx-1',
      'inv-ctx-1',
      new Date('2026-12-12T10:05:00.000Z'),
    );

    expect(ctx.graph_version).toBe('agv1_ctx');
    expect(ctx.assets.length).toBeLessThanOrEqual(50);
    expect(ctx.window).toEqual({
      start: '2026-12-12T09:45:00.000Z',
      end: '2026-12-12T10:05:00.000Z',
    });

    const gw = ctx.assets.find((a) => a.asset_ref === 'workload:edge-gateway');
    const host = ctx.assets.find(
      (a) => a.asset_ref === 'asset:node-host-win01',
    );
    const pdu = ctx.assets.find((a) => a.asset_ref === 'asset:unmapped-pdu');
    expect(gw?.telemetry).toEqual({
      service_name: 'edge-gateway',
      container_name: 'edge-gw',
    });
    expect(host?.telemetry).toEqual({
      node_id: 'node-win01',
      host_name: 'DESKTOP-HHD59JA',
    });
    expect(pdu).toBeUndefined();
    expect(ctx.edges.some((e) => e.kind === 'powered_by')).toBe(false);
  });
});

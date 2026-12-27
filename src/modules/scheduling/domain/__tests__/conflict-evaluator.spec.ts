import type { AssetGraphSnapshot } from '@modules/asset-topology';
import { evaluateWindowGuardrails } from '../conflict-evaluator';

const SNAPSHOT: AssetGraphSnapshot = {
  graph_version: 'agv1_test',
  generated_at: '2026-12-27T00:00:00.000Z',
  node_count: 6,
  edge_count: 5,
  nodes: [
    {
      ref: 'site:dc-1',
      kind: 'site',
      id: 'dc-1',
      name: 'DC-1',
      status: 'ACTIVE',
      asset_type: null,
      labels: {},
    },
    {
      ref: 'rack:rack-a1',
      kind: 'rack',
      id: 'rack-a1',
      name: 'Rack A1',
      status: 'ACTIVE',
      asset_type: null,
      labels: {},
    },
    {
      ref: 'asset:pdu-a',
      kind: 'asset',
      id: 'pdu-a',
      name: 'PDU A',
      status: 'ACTIVE',
      asset_type: 'PDU',
      labels: {},
    },
    {
      ref: 'asset:pdu-b',
      kind: 'asset',
      id: 'pdu-b',
      name: 'PDU B',
      status: 'ACTIVE',
      asset_type: 'PDU',
      labels: {},
    },
    {
      ref: 'asset:node-01',
      kind: 'asset',
      id: 'node-01',
      name: 'Node 01',
      status: 'ACTIVE',
      asset_type: 'NODE',
      labels: {},
    },
  ],
  edges: [
    {
      id: 'e1',
      kind: 'contains',
      src_ref: 'site:dc-1',
      dst_ref: 'rack:rack-a1',
      weight: 1,
      source: 'derived',
    },
    {
      id: 'e2',
      kind: 'contains',
      src_ref: 'rack:rack-a1',
      dst_ref: 'asset:node-01',
      weight: 1,
      source: 'derived',
    },
    {
      id: 'e3',
      kind: 'powered_by',
      src_ref: 'asset:node-01',
      dst_ref: 'asset:pdu-a',
      weight: 1,
      source: 'explicit',
    },
    {
      id: 'e4',
      kind: 'powered_by',
      src_ref: 'asset:node-01',
      dst_ref: 'asset:pdu-b',
      weight: 1,
      source: 'explicit',
    },
  ],
};

describe('conflict-evaluator', () => {
  it('detects HARD_BLOCK REDUNDANCY_N_PLUS_1_LOSS when PDU-B overlaps PDU-A feeding Node-01', () => {
    const start = new Date('2026-12-27T19:00:00.000Z'); // 02:00 ICT
    const end = new Date('2026-12-27T20:00:00.000Z'); // 03:00 ICT

    const result = evaluateWindowGuardrails({
      scopeType: 'ASSET',
      scopeIds: ['pdu-b'],
      startsAtUtc: start,
      endsAtUtc: end,
      graphSnapshot: SNAPSHOT,
      activeFreezes: [],
      overlappingWindows: [
        {
          windowId: 'win-pdu-a',
          title: 'PDU A Maint',
          reason: 'Breaker check',
          scopeType: 'ASSET',
          scopeIds: ['pdu-a'],
          resolvedAssetRefs: ['asset:pdu-a'],
          startsAtUtc: start,
          endsAtUtc: end,
          status: 'SCHEDULED',
          source: 'MANUAL',
          sourceRefId: null,
          ticketId: null,
          incidentId: null,
          guardrailDecision: 'CLEAR',
          overrideReason: null,
          suppressedAlertCount: 0,
          reconciledAlertCount: 0,
          reconciledAtUtc: null,
          createdBy: 'op-1',
          createdAtUtc: new Date('2026-12-27T10:00:00.000Z'),
          updatedAtUtc: new Date('2026-12-27T10:00:00.000Z'),
          auditSequence: 1,
        },
      ],
      preferredHours: [{ dayOfWeek: 1, startHhmm: '02:00', endHhmm: '05:00' }],
      maxConcurrentWindowsPerRack: 2,
      dcTimezone: 'Asia/Ho_Chi_Minh',
    });

    expect(result.hardBlocks).toEqual([
      expect.objectContaining({
        code: 'REDUNDANCY_N_PLUS_1_LOSS',
        severity: 'HARD_BLOCK',
        downstreamAssetRef: 'asset:node-01',
        conflictingIds: ['win-pdu-a'],
      }),
    ]);
  });

  it('detects HARD_BLOCK CHANGE_FREEZE_OVERLAP when scope intersects active freeze', () => {
    const start = new Date('2026-12-27T19:00:00.000Z');
    const end = new Date('2026-12-27T20:00:00.000Z');

    const result = evaluateWindowGuardrails({
      scopeType: 'ASSET',
      scopeIds: ['node-01'],
      startsAtUtc: start,
      endsAtUtc: end,
      graphSnapshot: SNAPSHOT,
      activeFreezes: [
        {
          freezeId: 'frz-year-end',
          title: 'Year-end freeze',
          reason: 'Peak traffic',
          scopeType: 'SITE',
          scopeIds: ['dc-1'],
          startsAtUtc: new Date('2026-12-27T00:00:00.000Z'),
          endsAtUtc: new Date('2026-12-30T00:00:00.000Z'),
          status: 'ACTIVE',
          createdBy: 'admin-1',
          cancelledBy: null,
          cancelReason: null,
          createdAtUtc: new Date('2026-12-26T00:00:00.000Z'),
          updatedAtUtc: new Date('2026-12-26T00:00:00.000Z'),
          auditSequence: 1,
        },
      ],
      overlappingWindows: [],
      preferredHours: [],
      maxConcurrentWindowsPerRack: 2,
      dcTimezone: 'Asia/Ho_Chi_Minh',
    });

    expect(result.hardBlocks).toEqual([
      expect.objectContaining({
        code: 'CHANGE_FREEZE_OVERLAP',
        conflictingIds: ['frz-year-end'],
      }),
    ]);
  });
});

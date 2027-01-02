/* eslint-disable @typescript-eslint/unbound-method */
import type {
  AssetGraphQueriesPort,
  AssetGraphSnapshot,
} from '@modules/asset-topology';
import type { MonitoringWindowReconciliationPort } from '@modules/monitoring';
import type {
  OutboxWriterPort,
  UnitOfWorkContext,
  UnitOfWorkPort,
} from '@platform/events';
import type { MaintenanceWindowRecord } from '../../domain/maintenance-window';
import {
  SchedulingGuardrailBlockedError,
  SchedulingOverrideForbiddenError,
} from '../../domain/scheduling.errors';
import { MaintenanceWindowUseCases } from '../maintenance-window.use-cases';
import type { SchedulingStorePort } from '../scheduling-store.port';

const NOW = new Date('2026-12-27T10:00:00.000Z');
const DUMMY_CTX = {} as UnitOfWorkContext;

const SNAPSHOT: AssetGraphSnapshot = {
  graph_version: 'agv1_1',
  generated_at: NOW.toISOString(),
  node_count: 3,
  edge_count: 2,
  nodes: [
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
      kind: 'powered_by',
      src_ref: 'asset:node-01',
      dst_ref: 'asset:pdu-a',
      weight: 1,
      source: 'explicit',
    },
    {
      id: 'e2',
      kind: 'powered_by',
      src_ref: 'asset:node-01',
      dst_ref: 'asset:pdu-b',
      weight: 1,
      source: 'explicit',
    },
  ],
};

describe('MaintenanceWindowUseCases', () => {
  function createHarness() {
    const windows = new Map<string, MaintenanceWindowRecord>();
    const store: jest.Mocked<SchedulingStorePort> = {
      findPolicy: jest.fn().mockResolvedValue(null),
      savePolicy: jest.fn(),
      findChangeFreezeById: jest.fn().mockResolvedValue(null),
      saveChangeFreeze: jest.fn(),
      listChangeFreezes: jest.fn(),
      findOverlappingActiveFreezes: jest.fn().mockResolvedValue([]),
      findWindowById: jest.fn<
        Promise<MaintenanceWindowRecord | null>,
        [string, UnitOfWorkContext?]
      >((id: string) => Promise.resolve(windows.get(id) ?? null)),
      saveWindow: jest.fn<
        Promise<MaintenanceWindowRecord>,
        [MaintenanceWindowRecord, UnitOfWorkContext]
      >((w: MaintenanceWindowRecord) => {
        const saved = { ...w, auditSequence: w.auditSequence + 1 };
        windows.set(saved.windowId, saved);
        return Promise.resolve(saved);
      }),
      listWindows: jest.fn(),
      findOverlappingWindows: jest.fn<
        Promise<readonly MaintenanceWindowRecord[]>,
        [Date, Date, UnitOfWorkContext?]
      >(() => Promise.resolve([...windows.values()])),
      findActiveWindowsCoveringTarget: jest.fn().mockResolvedValue([]),
      incrementSuppressedAlertCount: jest.fn().mockResolvedValue(undefined),
      findPmScheduleById: jest.fn(),
      savePmSchedule: jest.fn(),
      listPmSchedules: jest.fn(),
      findOccurrenceByKey: jest.fn(),
      findLatestOccurrenceForSchedule: jest.fn(),
      saveOccurrence: jest.fn(),
      listOccurrences: jest.fn(),
      listUpcomingOccurrences: jest.fn(),
      findProposalById: jest.fn(),
      saveProposal: jest.fn(),
      listProposals: jest.fn(),
      findIdempotency: jest.fn().mockResolvedValue(null),
      saveIdempotency: jest.fn().mockResolvedValue(undefined),
    };

    const assetGraph: jest.Mocked<AssetGraphQueriesPort> = {
      getSnapshot: jest.fn().mockResolvedValue(SNAPSHOT),
      computeBlastRadius: jest.fn(),
      resolveAndComputeBlastRadius: jest.fn(),
      resolveTelemetryTarget: jest.fn(),
      computeUndirectedDistance: jest.fn(),
      computeCausalDistance: jest.fn(),
      resolveLocationScope: jest.fn(),
    };

    const reconciliation: jest.Mocked<MonitoringWindowReconciliationPort> = {
      reconcileClosedWindow: jest.fn().mockResolvedValue({
        schema_version: '1.0',
        window_id: 'win-id-1',
        reconciled_at_utc: NOW.toISOString(),
        evaluated_count: 2,
        correlated_count: 1,
        reanchored_window_count: 0,
        retained_asset_maintenance_count: 1,
        affected_incident_ids: ['inc-1'],
      }),
    };

    const unitOfWork: UnitOfWorkPort = {
      run: ((work: (ctx: UnitOfWorkContext) => unknown) =>
        Promise.resolve(work(DUMMY_CTX))) as UnitOfWorkPort['run'],
    };

    const outbox: jest.Mocked<OutboxWriterPort> = {
      append: jest.fn().mockResolvedValue(undefined),
    };

    let seq = 0;
    const useCases = new MaintenanceWindowUseCases(
      store,
      assetGraph,
      reconciliation,
      unitOfWork,
      outbox,
      'Asia/Ho_Chi_Minh',
      () => NOW,
      () => `id-${++seq}`,
    );

    return { useCases, store, reconciliation, outbox };
  }

  it('activates immediately when starts_at_utc <= now and reconciles on endEarly', async () => {
    const h = createHarness();

    const created = await h.useCases.create(
      {
        title: 'Urgent Node 01 patch',
        reason: 'Kernel fix',
        scope_type: 'ASSET',
        scope_ids: ['node-01'],
        starts_at_utc: '2026-12-27T09:55:00.000Z',
        ends_at_utc: '2026-12-27T11:00:00.000Z',
      },
      {
        type: 'user',
        id: 'op-1',
        permissions: ['scheduling:manage'],
      },
    );

    expect(created.status).toBe('ACTIVE');

    const closed = await h.useCases.endEarly(
      String(created.window_id),
      'Done early',
      { type: 'user', id: 'op-1', permissions: ['scheduling:manage'] },
    );

    expect(closed.status).toBe('COMPLETED');
    expect(closed.reconciled_alert_count).toBe(2);
    expect(h.reconciliation.reconcileClosedWindow).toHaveBeenCalledWith(
      expect.objectContaining({ windowId: created.window_id }),
    );
  });

  it('blocks N+1 PDU A/B overlap with 409, rejects non-override role, and permits scheduling:override with AuditFactV2', async () => {
    const h = createHarness();

    await h.useCases.create(
      {
        title: 'PDU A Maint',
        reason: 'Check',
        scope_type: 'ASSET',
        scope_ids: ['pdu-a'],
        starts_at_utc: '2026-12-27T12:00:00.000Z',
        ends_at_utc: '2026-12-27T13:00:00.000Z',
      },
      { type: 'user', id: 'op-1', permissions: ['scheduling:manage'] },
    );

    await expect(
      h.useCases.create(
        {
          title: 'PDU B Maint',
          reason: 'Check',
          scope_type: 'ASSET',
          scope_ids: ['pdu-b'],
          starts_at_utc: '2026-12-27T12:00:00.000Z',
          ends_at_utc: '2026-12-27T13:00:00.000Z',
        },
        { type: 'user', id: 'op-1', permissions: ['scheduling:manage'] },
      ),
    ).rejects.toThrow(SchedulingGuardrailBlockedError);

    await expect(
      h.useCases.create(
        {
          title: 'PDU B Maint',
          reason: 'Check',
          scope_type: 'ASSET',
          scope_ids: ['pdu-b'],
          starts_at_utc: '2026-12-27T12:00:00.000Z',
          ends_at_utc: '2026-12-27T13:00:00.000Z',
          override: {
            acknowledgement: 'OVERRIDE',
            reason: 'Emergency dual-PDU breaker test',
          },
        },
        { type: 'user', id: 'op-1', permissions: ['scheduling:manage'] },
      ),
    ).rejects.toThrow(SchedulingOverrideForbiddenError);

    const overridden = await h.useCases.create(
      {
        title: 'PDU B Maint',
        reason: 'Check',
        scope_type: 'ASSET',
        scope_ids: ['pdu-b'],
        starts_at_utc: '2026-12-27T12:00:00.000Z',
        ends_at_utc: '2026-12-27T13:00:00.000Z',
        override: {
          acknowledgement: 'OVERRIDE',
          reason: 'Emergency dual-PDU breaker test',
        },
      },
      {
        type: 'user',
        id: 'admin-1',
        permissions: ['scheduling:manage', 'scheduling:override'],
      },
    );

    expect(overridden.guardrail_decision).toBe('HARD_BLOCK_OVERRIDDEN');
    expect(h.outbox.append).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          action: 'SCHEDULING_HARD_BLOCK_OVERRIDDEN',
        }) as unknown,
      }),
      DUMMY_CTX,
    );
  });
});

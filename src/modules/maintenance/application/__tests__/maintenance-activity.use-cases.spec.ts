/* eslint-disable @typescript-eslint/unbound-method */
import type { AssetTopologyMaintenanceCommands } from '@modules/asset-topology';
import type { IncidentLifecycleCommandsPort } from '@modules/incidents';
import type { OutboxWriterPort, UnitOfWorkPort } from '@platform/events';
import type { MaintenanceActivityRecord } from '../../domain/maintenance-activity';
import {
  MaintenanceIdempotencyConflictError,
  MaintenanceValidationError,
} from '../../domain/maintenance.errors';
import { MaintenanceActivityCommandsAdapter } from '../maintenance-activity-commands.adapter';
import { MaintenanceActivityUseCases } from '../maintenance-activity.use-cases';
import type {
  MaintenanceIdempotencyRecord,
  MaintenanceStorePort,
} from '../maintenance-store.port';

function makeHarness(otherLockingCount = 0) {
  let stored: MaintenanceActivityRecord | null = null;
  const idem = new Map<string, MaintenanceIdempotencyRecord>();
  const store: jest.Mocked<MaintenanceStorePort> = {
    findById: jest.fn().mockImplementation(() => Promise.resolve(stored)),
    save: jest.fn().mockImplementation((rec: MaintenanceActivityRecord) => {
      stored = { ...rec, auditSequence: rec.auditSequence + 1 };
      return Promise.resolve(stored);
    }),
    list: jest
      .fn()
      .mockResolvedValue({ activities: [], nextCursorActivityId: null }),
    countOtherInProgressLockingActivities: jest
      .fn()
      .mockResolvedValue(otherLockingCount),
    findIdempotency: jest
      .fn()
      .mockImplementation((key: string) =>
        Promise.resolve(idem.get(key) ?? null),
      ),
    saveIdempotency: jest
      .fn()
      .mockImplementation((rec: MaintenanceIdempotencyRecord) => {
        idem.set(rec.key, rec);
        return Promise.resolve();
      }),
  };
  const assetMaintenance: jest.Mocked<AssetTopologyMaintenanceCommands> = {
    requestMaintenanceStateChange: jest.fn().mockResolvedValue(undefined),
  };
  const incidentLifecycle: jest.Mocked<IncidentLifecycleCommandsPort> = {
    markRemediating: jest.fn().mockResolvedValue(undefined),
  };
  const outbox: jest.Mocked<OutboxWriterPort> = {
    append: jest.fn().mockResolvedValue(undefined),
  };
  const uow: UnitOfWorkPort = { run: (work) => work({} as never) };
  let idSeq = 0;
  const useCases = new MaintenanceActivityUseCases(
    store,
    assetMaintenance,
    incidentLifecycle,
    uow,
    outbox,
    () => new Date('2026-12-21T01:00:00Z'),
    () => `id-${++idSeq}`,
  );
  return { useCases, store, assetMaintenance, incidentLifecycle, outbox };
}

describe('MaintenanceActivityUseCases', () => {
  it('links incident to REMEDIATING on create and enforces asset lock requirement', async () => {
    const h = makeHarness();
    await expect(
      h.useCases.create(
        {
          ticket_id: 77,
          title: 'Bad lock config',
          asset_ids: [],
          requires_asset_lock: true,
        },
        { type: 'user', id: 'op-1' },
      ),
    ).rejects.toThrow(MaintenanceValidationError);

    const created = await h.useCases.create(
      {
        ticket_id: 77,
        incident_id: 'inc-55',
        title: 'Replace PSU fan',
        asset_ids: ['asset-srv-01'],
        requires_asset_lock: true,
        steps: [{ title: 'Drain traffic', runbook_ref: 'rb-high-cpu' }],
      },
      { type: 'user', id: 'op-1' },
    );

    expect(created.status).toBe('PLANNED');
    expect(created.activity_id).toBe('maint-id-1');
    expect(h.incidentLifecycle.markRemediating).toHaveBeenCalledWith(
      'inc-55',
      'maint-id-1',
      77,
      { type: 'user', id: 'op-1' },
      expect.anything(),
    );
    expect(
      h.assetMaintenance.requestMaintenanceStateChange,
    ).not.toHaveBeenCalled();
    expect(
      h.outbox.append.mock.calls.some(
        (call) =>
          (call[0] as { event_type?: string }).event_type ===
          'maintenance.activity.created',
      ),
    ).toBe(true);
  });

  it('locks asset on start and unlocks on complete only when no other locking activity remains', async () => {
    const exclusive = makeHarness(0);
    const created = await exclusive.useCases.create(
      {
        ticket_id: 77,
        title: 'Thermal check',
        asset_ids: ['asset-crac-01'],
        requires_asset_lock: true,
      },
      { type: 'user', id: 'op-1' },
    );
    await exclusive.useCases.start(created.activity_id, {
      type: 'user',
      id: 'tech-1',
    });
    expect(
      exclusive.assetMaintenance.requestMaintenanceStateChange,
    ).toHaveBeenCalledWith(
      {
        assetId: 'asset-crac-01',
        targetState: 'MAINTENANCE',
        source: { type: 'maintenance_activity', id: created.activity_id },
      },
      { type: 'user', id: 'tech-1' },
    );

    const completed = await exclusive.useCases.complete(
      created.activity_id,
      'RESOLVED_CONFIRMED',
      'Done',
      { type: 'user', id: 'tech-1' },
    );
    expect(completed.status).toBe('COMPLETED');
    expect(
      exclusive.assetMaintenance.requestMaintenanceStateChange,
    ).toHaveBeenLastCalledWith(
      {
        assetId: 'asset-crac-01',
        targetState: 'ACTIVE',
        source: { type: 'maintenance_activity', id: created.activity_id },
      },
      { type: 'user', id: 'tech-1' },
    );

    // Concurrent locking activity prevents auto-unlock
    const shared = makeHarness(1);
    const c2 = await shared.useCases.create(
      {
        ticket_id: 78,
        title: 'Parallel work',
        asset_ids: ['asset-crac-01'],
        requires_asset_lock: true,
      },
      { type: 'user', id: 'op-1' },
    );
    await shared.useCases.start(c2.activity_id, { type: 'user', id: 'tech-2' });
    shared.assetMaintenance.requestMaintenanceStateChange.mockClear();
    await shared.useCases.complete(c2.activity_id, 'PARTIAL', null, {
      type: 'user',
      id: 'tech-2',
    });
    expect(
      shared.assetMaintenance.requestMaintenanceStateChange,
    ).not.toHaveBeenCalled();
  });

  it('never auto-unlocks on abort and never touches asset state on cancel', async () => {
    const h = makeHarness(0);
    const a1 = await h.useCases.create(
      {
        ticket_id: 80,
        title: 'Risky swap',
        asset_ids: ['asset-srv-02'],
        requires_asset_lock: true,
      },
      { type: 'user', id: 'op-1' },
    );
    await h.useCases.start(a1.activity_id, { type: 'user', id: 'tech-1' });
    h.assetMaintenance.requestMaintenanceStateChange.mockClear();
    const aborted = await h.useCases.abort(
      a1.activity_id,
      'Missing spare part',
      { type: 'user', id: 'op-1' },
    );
    expect(aborted.status).toBe('ABORTED');
    expect(
      h.assetMaintenance.requestMaintenanceStateChange,
    ).not.toHaveBeenCalled();

    const h2 = makeHarness(0);
    const a2 = await h2.useCases.create(
      {
        ticket_id: 81,
        title: 'Planned inspection',
        asset_ids: ['asset-srv-03'],
        requires_asset_lock: true,
      },
      { type: 'user', id: 'op-1' },
    );
    const cancelled = await h2.useCases.cancel(a2.activity_id, 'Not needed', {
      type: 'user',
      id: 'op-1',
    });
    expect(cancelled.status).toBe('CANCELLED');
    expect(
      h2.assetMaintenance.requestMaintenanceStateChange,
    ).not.toHaveBeenCalled();
  });

  it('rolls back locked assets and reverts activity to PLANNED if start locking fails mid-way', async () => {
    const h = makeHarness(0);
    const created = await h.useCases.create(
      {
        ticket_id: 90,
        title: 'Dual asset maintenance',
        asset_ids: ['asset-1', 'asset-2'],
        requires_asset_lock: true,
      },
      { type: 'user', id: 'op-1' },
    );

    h.assetMaintenance.requestMaintenanceStateChange
      .mockResolvedValueOnce(undefined) // asset-1 locked
      .mockRejectedValueOnce(new Error('asset-2 unavailable')) // asset-2 fails
      .mockResolvedValueOnce(undefined); // compensating unlock asset-1

    await expect(
      h.useCases.start(created.activity_id, {
        type: 'user',
        id: 'tech-1',
      }),
    ).rejects.toThrow('asset-2 unavailable');

    expect(
      h.assetMaintenance.requestMaintenanceStateChange,
    ).toHaveBeenLastCalledWith(
      {
        assetId: 'asset-1',
        targetState: 'ACTIVE',
        source: { type: 'maintenance_activity', id: created.activity_id },
      },
      { type: 'user', id: 'tech-1' },
    );
    const reloaded = await h.useCases.getDetail(created.activity_id);
    expect(reloaded.status).toBe('PLANNED');
    expect(reloaded.started_at).toBeNull();
  });

  it('replays identical Idempotency-Key and rejects mismatched payload with conflict', async () => {
    const h = makeHarness(0);
    const first = await h.useCases.create(
      {
        ticket_id: 91,
        title: 'Idempotent check',
        asset_ids: ['asset-1'],
      },
      { type: 'user', id: 'op-1' },
      'idem-maint-1',
    );
    const second = await h.useCases.create(
      {
        ticket_id: 91,
        title: 'Idempotent check',
        asset_ids: ['asset-1'],
      },
      { type: 'user', id: 'op-1' },
      'idem-maint-1',
    );
    expect(second.activity_id).toBe(first.activity_id);

    await expect(
      h.useCases.create(
        {
          ticket_id: 92,
          title: 'Different payload',
          asset_ids: ['asset-1'],
        },
        { type: 'user', id: 'op-1' },
        'idem-maint-1',
      ),
    ).rejects.toThrow(MaintenanceIdempotencyConflictError);
  });

  it('persists additive schedule fields, enforces UTC window ordering, and exposes MaintenanceActivityCommandsPort', async () => {
    const h = makeHarness(0);
    await expect(
      h.useCases.create(
        {
          ticket_id: 101,
          title: 'Invalid schedule order',
          asset_ids: ['asset-1'],
          scheduled_start_at_utc: '2026-12-28T04:00:00.000Z',
          scheduled_end_at_utc: '2026-12-28T03:00:00.000Z',
        },
        { type: 'user', id: 'op-1' },
      ),
    ).rejects.toThrow(MaintenanceValidationError);

    const adapter = new MaintenanceActivityCommandsAdapter(h.useCases);
    const summary = await adapter.createScheduledActivity(
      {
        ticket_id: 102,
        title: 'Monthly UPS Battery PM',
        asset_ids: ['asset-ups-01'],
        requires_asset_lock: false,
        schedule_id: 'pms-ups-01',
        occurrence_id: 'pmo-2026-12',
        maintenance_window_id: 'win-pm-01',
        scheduled_start_at_utc: '2026-12-28T02:00:00.000Z',
        scheduled_end_at_utc: '2026-12-28T03:00:00.000Z',
        due_at_utc: '2026-12-28T04:00:00.000Z',
      },
      { type: 'system', id: 'scheduling:pm-materializer' },
      'pm:pms-ups-01:2026-12',
    );

    expect(summary).toEqual({
      schema_version: '1.0',
      activity_id: 'maint-id-1',
      ticket_id: 102,
      incident_id: null,
      status: 'PLANNED',
      schedule_id: 'pms-ups-01',
      occurrence_id: 'pmo-2026-12',
      maintenance_window_id: 'win-pm-01',
      scheduled_start_at_utc: '2026-12-28T02:00:00.000Z',
      scheduled_end_at_utc: '2026-12-28T03:00:00.000Z',
      due_at_utc: '2026-12-28T04:00:00.000Z',
      created_at_utc: '2026-12-21T01:00:00.000Z',
    });
  });
});

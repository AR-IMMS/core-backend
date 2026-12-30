/* eslint-disable @typescript-eslint/unbound-method */
import type {
  AssetTopologyMaintenanceCommands,
  AssetTopologyQrResolverPort,
} from '@modules/asset-topology';
import type { IncidentLifecycleCommandsPort } from '@modules/incidents';
import type { OutboxWriterPort, UnitOfWorkPort } from '@platform/events';
import type { PlatformRealtimePublisherPort } from '@platform/realtime';
import type { MaintenanceActivityRecord } from '../../domain/maintenance-activity';
import {
  MaintenanceIdempotencyConflictError,
  MaintenanceTicketAccessDeniedError,
  MaintenanceTicketNotFoundError,
  MaintenanceValidationError,
} from '../../domain/maintenance.errors';
import { MaintenanceActivityCommandsAdapter } from '../maintenance-activity-commands.adapter';
import type { MaintenanceTicketAccessPort } from '../../contracts/maintenance-ticket-access.port';
import { MaintenanceActivityUseCases } from '../maintenance-activity.use-cases';
import type {
  MaintenanceIdempotencyRecord,
  MaintenanceStorePort,
} from '../maintenance-store.port';

function makeHarness(
  otherLockingCount = 0,
  ticketAccess?: MaintenanceTicketAccessPort,
  options?: {
    realtime?: jest.Mocked<PlatformRealtimePublisherPort>;
    qrResolver?: jest.Mocked<AssetTopologyQrResolverPort>;
  },
) {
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
    ticketAccess,
    undefined,
    options?.realtime,
    options?.qrResolver,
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

  it('enforces BR-01 ticket verification on create and defaults assigned_to', async () => {
    const verifyTicketAccess = jest
      .fn()
      .mockResolvedValueOnce({ status: 'not_found' })
      .mockResolvedValueOnce({ status: 'denied' })
      .mockResolvedValueOnce({
        status: 'allowed',
        assignedToUserId: 'tech-assigned',
      });
    const h = makeHarness(0, { verifyTicketAccess });

    await expect(
      h.useCases.create(
        { ticket_id: 404, title: 'Missing ticket', asset_ids: [] },
        { type: 'user', id: 'op-1', role: 'OPERATOR' },
      ),
    ).rejects.toThrow(MaintenanceTicketNotFoundError);

    await expect(
      h.useCases.create(
        { ticket_id: 403, title: 'Denied ticket', asset_ids: [] },
        { type: 'user', id: 'tech-other', role: 'TECHNICIAN' },
      ),
    ).rejects.toThrow(MaintenanceTicketAccessDeniedError);

    const created = await h.useCases.create(
      { ticket_id: 100, title: 'Valid ticket', asset_ids: ['asset-1'] },
      { type: 'user', id: 'op-1', role: 'OPERATOR' },
    );
    expect(created.assigned_to).toBe('tech-assigned');
  });

  it('enforces BR-02 technician access and audits operator assignee override', async () => {
    const verifyTicketAccess = jest
      .fn()
      .mockResolvedValueOnce({
        status: 'allowed',
        assignedToUserId: 'tech-assigned',
      })
      .mockResolvedValueOnce({ status: 'denied' });
    const h = makeHarness(0, { verifyTicketAccess });

    const created = await h.useCases.create(
      {
        ticket_id: 200,
        title: 'Assignee check',
        asset_ids: ['asset-1'],
        steps: [{ step_id: 's1', title: 'Check PSU' }],
      },
      { type: 'user', id: 'op-1', role: 'OPERATOR' },
    );

    await expect(
      h.useCases.start(created.activity_id, {
        type: 'user',
        id: 'tech-other',
        role: 'TECHNICIAN',
      }),
    ).rejects.toThrow(MaintenanceTicketAccessDeniedError);

    const started = await h.useCases.start(created.activity_id, {
      type: 'user',
      id: 'op-override',
      role: 'OPERATOR',
    });
    expect(started.status).toBe('IN_PROGRESS');

    const startAuditCall = h.outbox.append.mock.calls.find(
      (call) =>
        (call[0] as { payload?: { action?: string } }).payload?.action ===
        'maintenance.activity.started',
    );
    expect(
      (
        startAuditCall?.[0] as {
          payload: { changes: Array<{ field: string; after?: unknown }> };
        }
      ).payload.changes,
    ).toContainEqual({ field: 'assignee_override', after: true });
  });

  it('verifies QR codes, attaches evidence refs, and publishes maintenance SSE events', async () => {
    const realtime: jest.Mocked<PlatformRealtimePublisherPort> = {
      publish: jest.fn().mockResolvedValue(undefined),
    };
    const qrResolver: jest.Mocked<AssetTopologyQrResolverPort> = {
      resolve: jest
        .fn()
        .mockResolvedValueOnce({ target_type: 'asset', target_id: 'asset-1' })
        .mockResolvedValueOnce(null),
    };
    const h = makeHarness(0, undefined, { realtime, qrResolver });

    const created = await h.useCases.create(
      {
        ticket_id: 300,
        title: 'Field QR & evidence',
        asset_ids: ['asset-1'],
        steps: [{ step_id: 's1', title: 'Inspect fan' }],
      },
      { type: 'user', id: 'op-1' },
    );
    await h.useCases.start(created.activity_id, {
      type: 'user',
      id: 'tech-1',
    });

    const matchedRes = await h.useCases.verifyQr(
      created.activity_id,
      { qr_value: 'qr-good' },
      { type: 'user', id: 'tech-1' },
    );
    expect(matchedRes.qr_verifications).toHaveLength(1);
    expect(matchedRes.qr_verifications[0].matched).toBe(true);
    expect(matchedRes.qr_verifications[0].asset_id).toBe('asset-1');

    const unmatchedRes = await h.useCases.verifyQr(
      created.activity_id,
      { qr_value: 'qr-bad' },
      { type: 'user', id: 'tech-1' },
    );
    expect(unmatchedRes.qr_verifications).toHaveLength(2);
    expect(unmatchedRes.qr_verifications[1].matched).toBe(false);

    const withEv = await h.useCases.addEvidence(
      created.activity_id,
      {
        ref: 'evidence://photo-1',
        label: 'Before replacement',
        media_type: 'image/png',
        step_id: 's1',
      },
      { type: 'user', id: 'tech-1' },
    );
    expect(withEv.evidence_refs).toHaveLength(1);
    expect(withEv.evidence_refs[0].step_id).toBe('s1');

    const publishedTypes = realtime.publish.mock.calls.map(
      (call) => `${call[0].topic}:${call[0].type}`,
    );
    expect(publishedTypes).toEqual([
      'maintenance:maintenance.activity.created',
      'maintenance:maintenance.activity.started',
      'maintenance:maintenance.activity.qr_verified',
      'maintenance:maintenance.activity.qr_verified',
      'maintenance:maintenance.activity.evidence_added',
    ]);
  });
});

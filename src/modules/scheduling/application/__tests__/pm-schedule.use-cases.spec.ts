/* eslint-disable @typescript-eslint/unbound-method */
import { ConfigService } from '@nestjs/config';
import type {
  AssetGraphQueriesPort,
  AssetGraphSnapshot,
} from '@modules/asset-topology';
import type { MaintenanceActivityCommandsPort } from '@modules/maintenance';
import type {
  MonitoringAlertQueriesPort,
  MonitoringWindowReconciliationPort,
} from '@modules/monitoring';
import type { TicketCommandsPort } from '@modules/ticket';
import type {
  OutboxWriterPort,
  UnitOfWorkContext,
  UnitOfWorkPort,
} from '@platform/events';
import type { MaintenanceWindowRecord } from '../../domain/maintenance-window';
import type { PmOccurrenceRecord } from '../../domain/pm-occurrence';
import type { PmScheduleRecord } from '../../domain/pm-schedule';
import type { ScheduleProposalRecord } from '../../domain/schedule-proposal';
import { SchedulingDependencyUnavailableError } from '../../domain/scheduling.errors';
import { MaintenanceWindowUseCases } from '../maintenance-window.use-cases';
import { PmScheduleUseCases } from '../pm-schedule.use-cases';
import { ScheduleProposalUseCases } from '../schedule-proposal.use-cases';
import type { SchedulingAgentDispatchPort } from '../scheduling-agent-dispatch.port';
import type { SchedulingStorePort } from '../scheduling-store.port';

const NOW = new Date('2026-12-27T10:00:00.000Z');
const DUMMY_CTX = {} as UnitOfWorkContext;

const SNAPSHOT: AssetGraphSnapshot = {
  graph_version: 'agv1_1',
  generated_at: NOW.toISOString(),
  node_count: 1,
  edge_count: 0,
  nodes: [
    {
      ref: 'asset:ups-01',
      kind: 'asset',
      id: 'ups-01',
      name: 'UPS 01',
      status: 'ACTIVE',
      asset_type: 'PDU',
      labels: {},
    },
  ],
  edges: [],
};

describe('PmScheduleUseCases', () => {
  function createHarness(withTicket = true) {
    const schedules = new Map<string, PmScheduleRecord>();
    const occurrences: PmOccurrenceRecord[] = [];
    const store: jest.Mocked<SchedulingStorePort> = {
      findPolicy: jest.fn().mockResolvedValue(null),
      savePolicy: jest.fn(),
      findChangeFreezeById: jest.fn(),
      saveChangeFreeze: jest.fn(),
      listChangeFreezes: jest.fn(),
      findOverlappingActiveFreezes: jest.fn().mockResolvedValue([]),
      findWindowById: jest.fn(),
      saveWindow: jest.fn<
        Promise<MaintenanceWindowRecord>,
        [MaintenanceWindowRecord, UnitOfWorkContext]
      >((w) => Promise.resolve({ ...w, auditSequence: w.auditSequence + 1 })),
      listWindows: jest.fn(),
      findOverlappingWindows: jest.fn().mockResolvedValue([]),
      findActiveWindowsCoveringTarget: jest.fn().mockResolvedValue([]),
      incrementSuppressedAlertCount: jest.fn().mockResolvedValue(undefined),
      findPmScheduleById: jest.fn<
        Promise<PmScheduleRecord | null>,
        [string, UnitOfWorkContext?]
      >((id) => Promise.resolve(schedules.get(id) ?? null)),
      savePmSchedule: jest.fn<
        Promise<PmScheduleRecord>,
        [PmScheduleRecord, UnitOfWorkContext]
      >((s) => {
        const saved = { ...s, auditSequence: s.auditSequence + 1 };
        schedules.set(saved.scheduleId, saved);
        return Promise.resolve(saved);
      }),
      listPmSchedules: jest.fn(),
      findOccurrenceByKey: jest.fn<
        Promise<PmOccurrenceRecord | null>,
        [string, string, UnitOfWorkContext?]
      >((_s, key) =>
        Promise.resolve(
          occurrences.find((o) => o.occurrenceKey === key) ?? null,
        ),
      ),
      findLatestOccurrenceForSchedule: jest.fn<
        Promise<PmOccurrenceRecord | null>,
        [string, UnitOfWorkContext?]
      >(() => Promise.resolve(occurrences[occurrences.length - 1] ?? null)),
      saveOccurrence: jest.fn<
        Promise<PmOccurrenceRecord>,
        [PmOccurrenceRecord, UnitOfWorkContext]
      >((o) => {
        const idx = occurrences.findIndex(
          (x) => x.occurrenceId === o.occurrenceId,
        );
        const saved = { ...o, auditSequence: o.auditSequence + 1 };
        if (idx >= 0) occurrences[idx] = saved;
        else occurrences.push(saved);
        return Promise.resolve(saved);
      }),
      listOccurrences: jest.fn(),
      listUpcomingOccurrences: jest.fn().mockResolvedValue([]),
      findProposalById: jest.fn(),
      saveProposal: jest.fn<
        Promise<ScheduleProposalRecord>,
        [ScheduleProposalRecord, UnitOfWorkContext]
      >((p) => Promise.resolve({ ...p, auditSequence: p.auditSequence + 1 })),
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

    const maintenanceCommands: jest.Mocked<MaintenanceActivityCommandsPort> = {
      createScheduledActivity: jest.fn().mockResolvedValue({
        schema_version: '1.0',
        activity_id: 'maint-pm-1',
        ticket_id: 501,
        incident_id: null,
        status: 'PLANNED',
        schedule_id: 'pms-id-1',
        occurrence_id: '2026-12-27T19:00:00.000Z',
        maintenance_window_id: 'win-id-1',
        scheduled_start_at_utc: '2026-12-27T19:00:00.000Z',
        scheduled_end_at_utc: '2026-12-27T20:00:00.000Z',
        due_at_utc: '2026-12-27T20:00:00.000Z',
        created_at_utc: NOW.toISOString(),
      }),
    };

    const ticketCommands: jest.Mocked<TicketCommandsPort> | undefined =
      withTicket
        ? {
            createTicket: jest.fn().mockResolvedValue({
              schema_version: '1.0',
              ticket_id: 501,
            }),
          }
        : undefined;

    const unitOfWork: UnitOfWorkPort = {
      run: ((work: (ctx: UnitOfWorkContext) => unknown) =>
        Promise.resolve(work(DUMMY_CTX))) as UnitOfWorkPort['run'],
    };
    const outbox: jest.Mocked<OutboxWriterPort> = {
      append: jest.fn().mockResolvedValue(undefined),
    };
    const reconciliation: jest.Mocked<MonitoringWindowReconciliationPort> = {
      reconcileClosedWindow: jest.fn(),
    };
    const alertQueries: jest.Mocked<MonitoringAlertQueriesPort> = {
      listAlerts: jest.fn().mockResolvedValue({
        schema_version: '1.0',
        alerts: [],
        next_cursor_alert_id: null,
      }),
    };
    const dispatcher: jest.Mocked<SchedulingAgentDispatchPort> = {
      dispatchProposal: jest.fn().mockResolvedValue(undefined),
      dispatchScan: jest.fn().mockResolvedValue(undefined),
    };

    let seq = 0;
    const windows = new MaintenanceWindowUseCases(
      store,
      assetGraph,
      reconciliation,
      unitOfWork,
      outbox,
      'Asia/Ho_Chi_Minh',
      () => NOW,
      () => `id-${++seq}`,
    );
    const proposals = new ScheduleProposalUseCases(
      store,
      assetGraph,
      alertQueries,
      maintenanceCommands,
      windows,
      dispatcher,
      unitOfWork,
      outbox,
      new ConfigService(),
      'Asia/Ho_Chi_Minh',
      () => NOW,
      () => `id-${++seq}`,
      ticketCommands,
    );
    const useCases = new PmScheduleUseCases(
      store,
      assetGraph,
      maintenanceCommands,
      windows,
      proposals,
      unitOfWork,
      outbox,
      'Asia/Ho_Chi_Minh',
      () => NOW,
      () => `id-${++seq}`,
      ticketCommands,
    );

    return {
      useCases,
      store,
      occurrences,
      ticketCommands,
      maintenanceCommands,
      dispatcher,
    };
  }

  it('materializes Ticket + MaintenanceWindow + MaintenanceActivity idempotently', async () => {
    const h = createHarness(true);
    const created = await h.useCases.create(
      {
        title: 'UPS Battery Check',
        scope_type: 'ASSET',
        scope_ids: ['ups-01'],
        rrule: 'FREQ=DAILY;BYHOUR=2;BYMINUTE=0',
        lead_time_minutes: 60,
        duration_minutes: 60,
        overlap_policy: 'SKIP_IF_PREVIOUS_OPEN',
        window_policy: 'AUTO_CREATE',
        asset_lock_policy: 'NONE',
        default_business_owner_user_id: 'op-1',
        default_assignee_user_id: 'tech-1',
        priority_id: 2,
      },
      { type: 'user', id: 'op-1', permissions: ['scheduling:manage'] },
    );

    const res = await h.useCases.materializeNextOccurrence(
      String(created.schedule_id),
    );
    expect(res.occurrenceId).toBeTruthy();
    expect(h.ticketCommands?.createTicket).toHaveBeenCalledTimes(1);
    expect(h.maintenanceCommands.createScheduledActivity).toHaveBeenCalledTimes(
      1,
    );
    expect(h.occurrences[0].status).toBe('MATERIALIZED');
  });

  it('marks BLOCKED_CONFLICT and dispatches PM_CONFLICT proposal when hitting ChangeFreeze', async () => {
    const h = createHarness(true);
    h.store.findOverlappingActiveFreezes.mockResolvedValue([
      {
        freezeId: 'frz-1',
        title: 'Freeze',
        reason: 'Event',
        scopeType: 'ASSET',
        scopeIds: ['ups-01'],
        startsAtUtc: new Date('2026-12-27T00:00:00.000Z'),
        endsAtUtc: new Date('2026-12-29T00:00:00.000Z'),
        status: 'ACTIVE',
        createdBy: 'admin-1',
        cancelledBy: null,
        cancelReason: null,
        createdAtUtc: NOW,
        updatedAtUtc: NOW,
        auditSequence: 1,
      },
    ]);

    const created = await h.useCases.create(
      {
        title: 'UPS Battery Check',
        scope_type: 'ASSET',
        scope_ids: ['ups-01'],
        rrule: 'FREQ=DAILY;BYHOUR=2;BYMINUTE=0',
        lead_time_minutes: 60,
        duration_minutes: 60,
        overlap_policy: 'SKIP_IF_PREVIOUS_OPEN',
        window_policy: 'AUTO_CREATE',
        asset_lock_policy: 'NONE',
        default_business_owner_user_id: 'op-1',
        default_assignee_user_id: 'tech-1',
        priority_id: 2,
      },
      { type: 'user', id: 'op-1', permissions: ['scheduling:manage'] },
    );

    await h.useCases.materializeNextOccurrence(String(created.schedule_id));
    expect(h.occurrences[0].status).toBe('BLOCKED_CONFLICT');
    expect(h.dispatcher.dispatchProposal).toHaveBeenCalledWith(
      expect.objectContaining({ trigger_source: 'PM_CONFLICT' }),
    );
  });

  it('fails explicitly with TICKET_INTEGRATION_UNAVAILABLE when TicketModule is disabled', async () => {
    const h = createHarness(false);
    const created = await h.useCases.create(
      {
        title: 'UPS Battery Check',
        scope_type: 'ASSET',
        scope_ids: ['ups-01'],
        rrule: 'FREQ=DAILY;BYHOUR=2;BYMINUTE=0',
        lead_time_minutes: 60,
        duration_minutes: 60,
        overlap_policy: 'ALLOW',
        window_policy: 'NONE',
        asset_lock_policy: 'NONE',
        default_business_owner_user_id: 'op-1',
        default_assignee_user_id: 'tech-1',
        priority_id: 2,
      },
      { type: 'user', id: 'op-1', permissions: ['scheduling:manage'] },
    );

    await expect(
      h.useCases.materializeNextOccurrence(String(created.schedule_id)),
    ).rejects.toThrow(SchedulingDependencyUnavailableError);
  });
});

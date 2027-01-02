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
import type {
  OutboxWriterPort,
  UnitOfWorkContext,
  UnitOfWorkPort,
} from '@platform/events';
import type { MaintenanceWindowRecord } from '../../domain/maintenance-window';
import type { ScheduleProposalRecord } from '../../domain/schedule-proposal';
import { MaintenanceWindowUseCases } from '../maintenance-window.use-cases';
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
      ref: 'asset:node-01',
      kind: 'asset',
      id: 'node-01',
      name: 'Node 01',
      status: 'ACTIVE',
      asset_type: 'NODE',
      labels: {},
    },
  ],
  edges: [],
};

describe('ScheduleProposalUseCases', () => {
  it('supports On-Demand request -> AI callback -> 1-click approve creating Window', async () => {
    const proposals = new Map<string, ScheduleProposalRecord>();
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
      findPmScheduleById: jest.fn(),
      savePmSchedule: jest.fn(),
      listPmSchedules: jest.fn(),
      findOccurrenceByKey: jest.fn(),
      findLatestOccurrenceForSchedule: jest.fn(),
      saveOccurrence: jest.fn(),
      listOccurrences: jest.fn(),
      listUpcomingOccurrences: jest.fn().mockResolvedValue([]),
      findProposalById: jest.fn<
        Promise<ScheduleProposalRecord | null>,
        [string, UnitOfWorkContext?]
      >((id) => Promise.resolve(proposals.get(id) ?? null)),
      saveProposal: jest.fn<
        Promise<ScheduleProposalRecord>,
        [ScheduleProposalRecord, UnitOfWorkContext]
      >((p) => {
        const saved = { ...p, auditSequence: p.auditSequence + 1 };
        proposals.set(saved.proposalId, saved);
        return Promise.resolve(saved);
      }),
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
    const alertQueries: jest.Mocked<MonitoringAlertQueriesPort> = {
      listAlerts: jest.fn().mockResolvedValue({
        schema_version: '1.0',
        alerts: [],
        next_cursor_alert_id: null,
      }),
    };
    const maintenanceCommands: jest.Mocked<MaintenanceActivityCommandsPort> = {
      createScheduledActivity: jest.fn(),
    };
    const reconciliation: jest.Mocked<MonitoringWindowReconciliationPort> = {
      reconcileClosedWindow: jest.fn(),
    };
    const dispatcher: jest.Mocked<SchedulingAgentDispatchPort> = {
      dispatchProposal: jest.fn().mockResolvedValue(undefined),
      dispatchScan: jest.fn().mockResolvedValue(undefined),
    };
    const unitOfWork: UnitOfWorkPort = {
      run: ((work: (ctx: UnitOfWorkContext) => unknown) =>
        Promise.resolve(work(DUMMY_CTX))) as UnitOfWorkPort['run'],
    };
    const outbox: jest.Mocked<OutboxWriterPort> = {
      append: jest.fn().mockResolvedValue(undefined),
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
    const useCases = new ScheduleProposalUseCases(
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
    );

    const requested = await useCases.requestProposal(
      {
        target_asset_refs: ['asset:node-01'],
        duration_minutes: 30,
        search_from_utc: '2026-12-27T11:00:00.000Z',
        search_to_utc: '2026-12-28T11:00:00.000Z',
        urgency: 'URGENT',
      },
      { type: 'user', id: 'op-1', permissions: ['scheduling:manage'] },
    );

    expect(requested.status).toBe('GENERATING');
    expect(dispatcher.dispatchProposal).toHaveBeenCalledTimes(1);

    const callbackResult = await useCases.submitCallback({
      schema_version: '1.0',
      proposal_id: String(requested.proposal_id),
      event_time_utc: NOW.toISOString(),
      ingested_time_utc: NOW.toISOString(),
      status: 'PROPOSED',
      synthesis_mode: 'DETERMINISTIC_FALLBACK',
      candidate_slots: [
        {
          slot_index: 0,
          starts_at_utc: '2026-12-27T11:00:00.000Z',
          ends_at_utc: '2026-12-27T11:30:00.000Z',
          score: 95,
          blast_radius_count: 1,
          soft_warnings: [],
          batch_consolidated_ids: [],
        },
      ],
      rationale: 'Earliest safe slot with zero conflicts',
      checklist_draft: [{ title: 'Verify node-01 health' }],
      citations: [],
    });

    expect(callbackResult.status).toBe('PROPOSED');

    const approved = await useCases.approve(
      String(requested.proposal_id),
      { selected_slot_index: 0 },
      { type: 'user', id: 'op-1', permissions: ['scheduling:manage'] },
    );

    expect(approved.status).toBe('APPROVED');
    expect(approved.approved_window_id).toBeTruthy();
  });

  it('supports CREATE_FROM_SCAN callback and hydrates upcoming occurrence metadata in triggerProactiveScan', async () => {
    const proposals = new Map<string, ScheduleProposalRecord>();
    const store: jest.Mocked<SchedulingStorePort> = {
      findPolicy: jest.fn().mockResolvedValue(null),
      savePolicy: jest.fn(),
      findChangeFreezeById: jest.fn(),
      saveChangeFreeze: jest.fn(),
      listChangeFreezes: jest.fn(),
      findOverlappingActiveFreezes: jest.fn().mockResolvedValue([]),
      findWindowById: jest.fn(),
      saveWindow: jest.fn(),
      listWindows: jest.fn(),
      findOverlappingWindows: jest.fn().mockResolvedValue([]),
      findActiveWindowsCoveringTarget: jest.fn().mockResolvedValue([]),
      incrementSuppressedAlertCount: jest.fn().mockResolvedValue(undefined),
      findPmScheduleById: jest.fn().mockResolvedValue({
        scheduleId: 'pms-1',
        title: 'Monthly PDU Check',
        description: null,
        scopeType: 'ASSET',
        scopeIds: ['node-01'],
        rrule: 'FREQ=MONTHLY',
        leadTimeMinutes: 1440,
        durationMinutes: 60,
        overlapPolicy: 'SKIP_IF_PREVIOUS_OPEN',
        windowPolicy: 'AUTO_CREATE',
        assetLockPolicy: 'NONE',
        checklistTemplate: [],
        defaultBusinessOwnerUserId: 'op-1',
        defaultAssigneeUserId: 'tech-1',
        assigneeRole: null,
        priorityId: 2,
        status: 'ACTIVE',
        nextRunAtUtc: NOW,
        createdBy: 'op-1',
        createdAtUtc: NOW,
        updatedAtUtc: NOW,
        auditSequence: 1,
      }),
      savePmSchedule: jest.fn(),
      listPmSchedules: jest.fn(),
      findOccurrenceByKey: jest.fn(),
      findLatestOccurrenceForSchedule: jest.fn(),
      saveOccurrence: jest.fn(),
      listOccurrences: jest.fn(),
      listUpcomingOccurrences: jest.fn().mockResolvedValue([
        {
          occurrenceId: 'pmo-1',
          scheduleId: 'pms-1',
          occurrenceKey: '2026-12-28T02:00:00.000Z',
          scheduledStartAtUtc: new Date('2026-12-28T02:00:00.000Z'),
          scheduledEndAtUtc: new Date('2026-12-28T03:00:00.000Z'),
          dueAtUtc: new Date('2026-12-28T03:00:00.000Z'),
          status: 'SCHEDULED',
          ticketId: null,
          activityId: null,
          windowId: null,
          proposalId: null,
          conflictFindings: [],
          updatedAtUtc: NOW,
          auditSequence: 1,
        },
      ]),
      findProposalById: jest.fn<
        Promise<ScheduleProposalRecord | null>,
        [string, UnitOfWorkContext?]
      >((id) => Promise.resolve(proposals.get(id) ?? null)),
      saveProposal: jest.fn<
        Promise<ScheduleProposalRecord>,
        [ScheduleProposalRecord, UnitOfWorkContext]
      >((p) => {
        const saved = { ...p, auditSequence: p.auditSequence + 1 };
        proposals.set(saved.proposalId, saved);
        return Promise.resolve(saved);
      }),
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
    const alertQueries: jest.Mocked<MonitoringAlertQueriesPort> = {
      listAlerts: jest.fn().mockResolvedValue({
        schema_version: '1.0',
        alerts: [],
        next_cursor_alert_id: null,
      }),
    };
    const maintenanceCommands: jest.Mocked<MaintenanceActivityCommandsPort> = {
      createScheduledActivity: jest.fn(),
    };
    const reconciliation: jest.Mocked<MonitoringWindowReconciliationPort> = {
      reconcileClosedWindow: jest.fn(),
    };
    const dispatcher: jest.Mocked<SchedulingAgentDispatchPort> = {
      dispatchProposal: jest.fn().mockResolvedValue(undefined),
      dispatchScan: jest.fn().mockResolvedValue(undefined),
    };
    const unitOfWork: UnitOfWorkPort = {
      run: ((work: (ctx: UnitOfWorkContext) => unknown) =>
        Promise.resolve(work(DUMMY_CTX))) as UnitOfWorkPort['run'],
    };
    const outbox: jest.Mocked<OutboxWriterPort> = {
      append: jest.fn().mockResolvedValue(undefined),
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
    const useCases = new ScheduleProposalUseCases(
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
    );

    await useCases.triggerProactiveScan(
      { lookback_days: 7, horizon_days: 7 },
      { type: 'user', id: 'op-1', permissions: ['scheduling:manage'] },
    );

    expect(dispatcher.dispatchScan).toHaveBeenCalledTimes(1);
    const dispatched = dispatcher.dispatchScan.mock.calls[0][0];
    expect(dispatched.upcoming_occurrences[0]).toMatchObject({
      occurrence_id: 'pmo-1',
      title: 'Monthly PDU Check',
      resolved_asset_refs: ['asset:node-01'],
    });

    const created = await useCases.submitCallback({
      schema_version: '1.0',
      callback_mode: 'CREATE_FROM_SCAN',
      proposal_id: 'prp-scan-abc123',
      scan_id: 'scan-1',
      trigger_source: 'PROACTIVE_SCAN',
      urgency: 'ROUTINE',
      target_asset_refs: ['asset:node-01'],
      event_time_utc: NOW.toISOString(),
      ingested_time_utc: NOW.toISOString(),
      status: 'PROPOSED',
      synthesis_mode: 'DETERMINISTIC_FALLBACK',
      fallback_reason_code: 'LLM_NOT_CONFIGURED',
      candidate_slots: [
        {
          slot_index: 0,
          starts_at_utc: '2026-12-27T19:00:00.000Z',
          ends_at_utc: '2026-12-27T20:00:00.000Z',
          score: 125,
          blast_radius_count: 0,
          soft_warnings: [],
          batch_consolidated_ids: ['pmo-1'],
        },
      ],
      rationale:
        '[CẢNH BÁO: LLM chưa được cấu hình] Khung giờ đề xuất bởi solver.',
      checklist_draft: [{ title: 'Inspect rack health' }],
      citations: [],
    });

    expect(created.proposal_id).toBe('prp-scan-abc123');
    expect(created.trigger_source).toBe('PROACTIVE_SCAN');
    expect(created.fallback_reason_code).toBe('LLM_NOT_CONFIGURED');
    expect(outbox.append).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          action: 'SCHEDULING_PROPOSAL_CREATED_FROM_SCAN',
        }) as Record<string, unknown>,
      }),
      DUMMY_CTX,
    );
  });

  it('rejects approving an expired proposal without creating a window and supports getById', async () => {
    const expiredProposal: ScheduleProposalRecord = {
      proposalId: 'prp-expired-1',
      triggerSource: 'ON_DEMAND',
      urgency: 'ROUTINE',
      status: 'PROPOSED',
      synthesisMode: 'DETERMINISTIC_FALLBACK',
      fallbackReasonCode: 'LLM_NOT_CONFIGURED',
      targetAssetRefs: ['asset:node-01'],
      incidentId: null,
      ticketId: null,
      pmOccurrenceId: null,
      candidateSlots: [
        {
          slotIndex: 0,
          startsAtUtc: new Date('2026-12-27T11:00:00.000Z'),
          endsAtUtc: new Date('2026-12-27T11:30:00.000Z'),
          score: 100,
          blastRadiusCount: 0,
          softWarnings: [],
          batchConsolidatedIds: [],
        },
      ],
      selectedSlotIndex: null,
      rationale: 'Expired test',
      checklistDraft: [],
      citations: [],
      abstainReason: null,
      approvedWindowId: null,
      approvedBy: null,
      rejectedReason: null,
      expiresAtUtc: new Date('2026-12-27T09:00:00.000Z'),
      createdAtUtc: new Date('2026-12-26T09:00:00.000Z'),
      updatedAtUtc: new Date('2026-12-26T09:00:00.000Z'),
      auditSequence: 1,
    };

    const store: jest.Mocked<SchedulingStorePort> = {
      findPolicy: jest.fn(),
      savePolicy: jest.fn(),
      findChangeFreezeById: jest.fn(),
      saveChangeFreeze: jest.fn(),
      listChangeFreezes: jest.fn(),
      findOverlappingActiveFreezes: jest.fn(),
      findWindowById: jest.fn(),
      saveWindow: jest.fn(),
      listWindows: jest.fn(),
      findOverlappingWindows: jest.fn(),
      findActiveWindowsCoveringTarget: jest.fn(),
      incrementSuppressedAlertCount: jest.fn().mockResolvedValue(undefined),
      findPmScheduleById: jest.fn(),
      savePmSchedule: jest.fn(),
      listPmSchedules: jest.fn(),
      findOccurrenceByKey: jest.fn(),
      findLatestOccurrenceForSchedule: jest.fn(),
      saveOccurrence: jest.fn(),
      listOccurrences: jest.fn(),
      listUpcomingOccurrences: jest.fn(),
      findProposalById: jest.fn((id: string) =>
        Promise.resolve(id === 'prp-expired-1' ? expiredProposal : null),
      ),
      saveProposal: jest.fn(),
      listProposals: jest.fn(),
      findIdempotency: jest.fn().mockResolvedValue(null),
      saveIdempotency: jest.fn(),
    };

    const assetGraph: jest.Mocked<AssetGraphQueriesPort> = {
      getSnapshot: jest.fn(),
      computeBlastRadius: jest.fn(),
      resolveAndComputeBlastRadius: jest.fn(),
      resolveTelemetryTarget: jest.fn(),
      computeUndirectedDistance: jest.fn(),
      computeCausalDistance: jest.fn(),
      resolveLocationScope: jest.fn(),
    };
    const alertQueries: jest.Mocked<MonitoringAlertQueriesPort> = {
      listAlerts: jest.fn(),
    };
    const maintenanceCommands: jest.Mocked<MaintenanceActivityCommandsPort> = {
      createScheduledActivity: jest.fn(),
    };
    const reconciliation: jest.Mocked<MonitoringWindowReconciliationPort> = {
      reconcileClosedWindow: jest.fn(),
    };
    const dispatcher: jest.Mocked<SchedulingAgentDispatchPort> = {
      dispatchProposal: jest.fn(),
      dispatchScan: jest.fn(),
    };
    const unitOfWork: UnitOfWorkPort = {
      run: ((work: (ctx: UnitOfWorkContext) => unknown) =>
        Promise.resolve(work(DUMMY_CTX))) as UnitOfWorkPort['run'],
    };
    const outbox: jest.Mocked<OutboxWriterPort> = {
      append: jest.fn(),
    };
    const windows = new MaintenanceWindowUseCases(
      store,
      assetGraph,
      reconciliation,
      unitOfWork,
      outbox,
      'Asia/Ho_Chi_Minh',
      () => NOW,
    );
    const useCases = new ScheduleProposalUseCases(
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
    );

    const found = await useCases.getById('prp-expired-1');
    expect(found.proposal_id).toBe('prp-expired-1');
    await expect(useCases.getById('prp-missing')).rejects.toThrow(
      'ScheduleProposal "prp-missing" was not found',
    );
    await expect(
      useCases.approve(
        'prp-expired-1',
        { selected_slot_index: 0 },
        { type: 'user', id: 'op-1', permissions: ['scheduling:manage'] },
      ),
    ).rejects.toThrow('Cannot approve an expired ScheduleProposal');
    expect(store.saveWindow).not.toHaveBeenCalled();
  });
});

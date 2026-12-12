/* eslint-disable @typescript-eslint/unbound-method */
import type { ConfigService } from '@nestjs/config';
import type { AssetGraphQueriesPort } from '@modules/asset-topology';
import type { OutboxWriterPort, UnitOfWorkPort } from '@platform/events';
import { INCIDENT_INVESTIGATION_REQUESTED_EVENT_TYPE } from '../../contracts';
import type { IncidentRecord } from '../../domain/incident';
import { IncidentEventBusService } from '../incident-event-bus.service';
import { IncidentLifecycleUseCases } from '../incident-lifecycle.use-cases';
import type { IncidentStorePort } from '../incident-store.port';
import type { InvestigationWorkflowSignalPort } from '../investigation-workflow-signal.port';

function candidateIncident(): IncidentRecord {
  const now = new Date('2026-12-12T10:00:00Z');
  return {
    incidentId: 'inc-101',
    title: 'Latency spike',
    status: 'CANDIDATE',
    severity: 'HIGH',
    derivedSeverity: 'HIGH',
    severityOverridden: false,
    siteId: 'site-dc-main',
    roomId: 'room-hall-a',
    rootAssetRef: 'workload:edge-gateway',
    assetRefs: ['workload:edge-gateway'],
    targetKeys: ['rule-1::edge-gateway'],
    alerts: [],
    investigations: [],
    investigationRuns: [],
    maintenanceActivityIds: [],
    ticketId: null,
    recoveryObserved: false,
    dismissReason: null,
    resolutionSummary: null,
    closureNote: null,
    openedAt: now,
    lastAlertAt: now,
    updatedAt: now,
    auditSequence: 1,
  };
}

function makeDeps(
  autoInvestigate: boolean,
  signalPort?: InvestigationWorkflowSignalPort,
) {
  let stored = candidateIncident();
  const store: jest.Mocked<IncidentStorePort> = {
    findById: jest.fn().mockImplementation(() => Promise.resolve(stored)),
    findByAlertFingerprint: jest.fn().mockResolvedValue(null),
    findActiveWithinWindow: jest.fn().mockResolvedValue([]),
    listIncidents: jest
      .fn()
      .mockResolvedValue({ incidents: [], nextCursorIncidentId: null }),
    saveIncident: jest.fn().mockImplementation((rec: IncidentRecord) => {
      stored = { ...rec, auditSequence: rec.auditSequence + 1 };
      return Promise.resolve(stored);
    }),
    saveTicketDraft: jest.fn(),
    findTicketDraft: jest.fn(),
    appendEvent: jest
      .fn()
      .mockImplementation((ev) => Promise.resolve({ ...ev, seq: 1 })),
    listEventsAfter: jest.fn().mockResolvedValue([]),
    findIdempotency: jest.fn().mockResolvedValue(null),
    saveIdempotency: jest.fn().mockResolvedValue(undefined),
  };
  const assetGraph: jest.Mocked<AssetGraphQueriesPort> = {
    getSnapshot: jest.fn(),
    computeBlastRadius: jest.fn().mockResolvedValue({
      root_asset_ref: 'workload:edge-gateway',
      graph_version: 'agv1',
      max_depth: 2,
      impacted: [],
    }),
    resolveTelemetryTarget: jest.fn(),
    computeUndirectedDistance: jest.fn(),
    resolveLocationScope: jest.fn(),
  };
  const outbox: jest.Mocked<OutboxWriterPort> = {
    append: jest.fn().mockResolvedValue(undefined),
  };
  const uow: UnitOfWorkPort = { run: (work) => work({} as never) };
  const eventBus = new IncidentEventBusService(store);
  const config = {
    get: jest.fn((k: string) =>
      k === 'INCIDENT_AUTO_INVESTIGATION_ENABLED' ? autoInvestigate : undefined,
    ),
  } as unknown as ConfigService;
  let idCounter = 0;
  const useCases = new IncidentLifecycleUseCases(
    store,
    assetGraph,
    uow,
    outbox,
    eventBus,
    () => new Date('2026-12-12T10:01:00Z'),
    () => `id-${++idCounter}`,
    config,
    signalPort,
  );
  return { useCases, store, outbox };
}

describe('IncidentLifecycleUseCases Phase 3 extensions', () => {
  it('confirm emits investigation.requested fact only when flag is enabled', async () => {
    const off = makeDeps(false);
    await off.useCases.confirmIncident('inc-101', 'confirmed', undefined, {
      type: 'human',
      id: 'op-1',
    });
    expect(off.outbox.append).toHaveBeenCalledTimes(1);

    const on = makeDeps(true);
    const res = await on.useCases.confirmIncident(
      'inc-101',
      'confirmed',
      undefined,
      {
        type: 'human',
        id: 'op-1',
      },
    );
    expect(res.status).toBe('OPEN');
    expect(res.investigation_runs).toEqual([
      {
        investigation_id: 'inv-id-1',
        status: 'REQUESTED',
        requested_at: '2026-12-12T10:01:00.000Z',
        completed_at: null,
        failure_code: null,
      },
    ]);
    expect(on.outbox.append).toHaveBeenCalledTimes(2);
    expect(on.outbox.append.mock.calls[1][0].event_type).toBe(
      INCIDENT_INVESTIGATION_REQUESTED_EVENT_TYPE,
    );
  });

  it('submitInvestigation completes run and signals Restate workflow best-effort', async () => {
    const signalPort: jest.Mocked<InvestigationWorkflowSignalPort> = {
      submitInvestigation: jest.fn(),
      reportReceived: jest
        .fn()
        .mockRejectedValue(new Error('Restate unreachable')),
    };
    const deps = makeDeps(true, signalPort);
    await deps.useCases.confirmIncident('inc-101', undefined, undefined, {
      type: 'human',
      id: 'op-1',
    });
    const detail = await deps.useCases.submitInvestigation(
      'inc-101',
      {
        investigation_id: 'inv-id-1',
        model: 'gemini-2.5-flash',
        graph_version: 'agv1',
        hypotheses: [
          {
            root_asset_ref: 'workload:edge-gateway',
            confidence: 0.9,
            summary: 'High CPU',
            evidence_refs: ['get_rca_ranking:abc'],
          },
        ],
        missing_data: [],
        checklist_draft: [],
        cost: {
          tool_calls: 5,
          prompt_tokens: 100,
          completion_tokens: 50,
          wall_clock_ms: 1200,
        },
        generated_at: '2026-12-12T10:01:20Z',
      },
      { type: 'service', id: 'sre-agent' },
    );

    expect(signalPort.reportReceived).toHaveBeenCalledWith({
      investigationId: 'inv-id-1',
      incidentId: 'inc-101',
    });
    expect(
      (detail.investigation_runs as Array<{ status: string }>)[0].status,
    ).toBe('COMPLETED');
  });
});

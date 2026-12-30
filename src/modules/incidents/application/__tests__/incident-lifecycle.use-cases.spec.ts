/* eslint-disable @typescript-eslint/unbound-method */
import type { ConfigService } from '@nestjs/config';
import type { AssetGraphQueriesPort } from '@modules/asset-topology';
import type { OutboxWriterPort, UnitOfWorkPort } from '@platform/events';
import {
  INCIDENT_FEEDBACK_SUBMITTED_EVENT_TYPE,
  INCIDENT_INVESTIGATION_REQUESTED_EVENT_TYPE,
} from '../../contracts';
import type { IncidentRecord } from '../../domain/incident';
import { IncidentStateConflictError } from '../../domain/incident.errors';
import {
  parseIncidentRequest,
  submitFeedbackSchema,
  submitInvestigationSchema,
} from '../../presentation/incidents.schemas';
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
    listTicketDraftsByIncident: jest.fn().mockResolvedValue([]),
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
    resolveAndComputeBlastRadius: jest.fn(),
    computeUndirectedDistance: jest.fn(),
    computeCausalDistance: jest.fn(),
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
  return { useCases, store, assetGraph, outbox, eventBus };
}

describe('IncidentLifecycleUseCases Phase 3 extensions', () => {
  it('confirm emits investigation.requested fact only when flag is enabled', async () => {
    const off = makeDeps(false);
    await off.useCases.confirmIncident('inc-101', 'confirmed', undefined, {
      type: 'human',
      id: 'op-1',
    });
    expect(off.outbox.append).toHaveBeenCalledTimes(2);
    expect(
      off.outbox.append.mock.calls.some(
        (call) =>
          (call[0] as { event_type?: string }).event_type ===
          INCIDENT_INVESTIGATION_REQUESTED_EVENT_TYPE,
      ),
    ).toBe(false);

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
    expect(on.outbox.append).toHaveBeenCalledTimes(3);
    expect(
      on.outbox.append.mock.calls.some(
        (call) =>
          (call[0] as { event_type?: string }).event_type ===
          INCIDENT_INVESTIGATION_REQUESTED_EVENT_TYPE,
      ),
    ).toBe(true);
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

  it('publishes SSE events only after unitOfWork commits and avoids duplicates on retry', async () => {
    const { useCases, store, eventBus } = makeDeps(true);
    const publishSpy = jest.spyOn(eventBus, 'publish');

    // Simulate rollback: uow runs callback, throws before commit
    const rollbackUow: UnitOfWorkPort = {
      run: async (work) => {
        await work({} as never);
        throw new Error('tx_aborted');
      },
    };
    const rollbackUseCases = new IncidentLifecycleUseCases(
      store,
      {
        getSnapshot: jest.fn(),
        computeBlastRadius: jest.fn().mockResolvedValue({
          root_asset_ref: 'workload:edge-gateway',
          graph_version: 'agv1',
          max_depth: 2,
          impacted: [],
        }),
        resolveTelemetryTarget: jest.fn(),
        resolveAndComputeBlastRadius: jest.fn(),
        computeUndirectedDistance: jest.fn(),
        computeCausalDistance: jest.fn(),
        resolveLocationScope: jest.fn(),
      },
      rollbackUow,
      { append: jest.fn().mockResolvedValue(undefined) },
      eventBus,
      () => new Date('2026-12-12T10:01:00Z'),
      () => 'ev-rb',
    );

    await expect(
      rollbackUseCases.confirmIncident('inc-101', 'confirmed', undefined, {
        type: 'human',
        id: 'op-1',
      }),
    ).rejects.toThrow('tx_aborted');
    expect(publishSpy).not.toHaveBeenCalled();

    // Simulate 1 retry before commit on a fresh CANDIDATE incident: events from attempt 1 must be discarded
    const retryDeps = makeDeps(true);
    const retryPublishSpy = jest.spyOn(retryDeps.eventBus, 'publish');
    const initialCandidate = await retryDeps.store.findById('inc-101');
    let attempts = 0;
    const retryUow: UnitOfWorkPort = {
      run: async (work) => {
        attempts += 1;
        if (attempts === 1) {
          await work({} as never);
          // Roll back in-memory store before retry attempt 2
          await retryDeps.store.saveIncident(initialCandidate!, {} as never);
          return work({} as never);
        }
        return work({} as never);
      },
    };
    const retryUseCases = new IncidentLifecycleUseCases(
      retryDeps.store,
      {
        getSnapshot: jest.fn(),
        computeBlastRadius: jest.fn().mockResolvedValue({
          root_asset_ref: 'workload:edge-gateway',
          graph_version: 'agv1',
          max_depth: 2,
          impacted: [],
        }),
        resolveTelemetryTarget: jest.fn(),
        resolveAndComputeBlastRadius: jest.fn(),
        computeUndirectedDistance: jest.fn(),
        computeCausalDistance: jest.fn(),
        resolveLocationScope: jest.fn(),
      },
      retryUow,
      { append: jest.fn().mockResolvedValue(undefined) },
      retryDeps.eventBus,
      () => new Date('2026-12-12T10:01:00Z'),
      () => 'ev-retry',
    );

    await retryUseCases.dismissIncident('inc-101', 'false alarm', undefined, {
      type: 'human',
      id: 'op-1',
    });
    expect(retryPublishSpy).toHaveBeenCalledTimes(1);
    expect(useCases).toBeDefined();
  });

  it('supports proactive resolve from OPEN and exposes detail fields', async () => {
    const deps = makeDeps(false);
    await deps.useCases.confirmIncident('inc-101', 'confirmed', undefined, {
      type: 'user',
      id: 'op-1',
    });
    const resolved = await deps.useCases.resolveIncident(
      'inc-101',
      'Cleared stuck worker pool',
      'idem-res-1',
      { type: 'user', id: 'op-1' },
    );
    expect(resolved.status).toBe('RESOLVED');
    expect(resolved.resolution_summary).toBe('Cleared stuck worker pool');
    expect(resolved.severity_overridden).toBe(false);
    expect(resolved.dismiss_reason).toBeNull();
    expect(resolved.closure_note).toBeNull();
    expect(resolved.last_alert_at).toBe('2026-12-12T10:00:00.000Z');
  });

  it('retryInvestigation queues a new run only in OPEN or INVESTIGATING', async () => {
    const deps = makeDeps(false);
    await expect(
      deps.useCases.retryInvestigation('inc-101', undefined, {
        type: 'user',
        id: 'op-1',
      }),
    ).rejects.toThrow(IncidentStateConflictError);

    await deps.useCases.confirmIncident('inc-101', undefined, undefined, {
      type: 'user',
      id: 'op-1',
    });
    const retried = await deps.useCases.retryInvestigation(
      'inc-101',
      'idem-retry-1',
      { type: 'user', id: 'op-1' },
    );
    expect(
      (retried.investigation_runs as Array<{ status: string }>)[0].status,
    ).toBe('REQUESTED');
    const eventTypes = deps.outbox.append.mock.calls.map(
      (call) => call[0].event_type,
    );
    expect(eventTypes).toContain(INCIDENT_INVESTIGATION_REQUESTED_EVENT_TYPE);
  });

  it('submitFeedback emits incidents.feedback.submitted v1 aligned with OperatorFeedbackV1', async () => {
    const deps = makeDeps(false);
    const ack = await deps.useCases.submitFeedback(
      'inc-101',
      {
        investigation_id: 'inv-42',
        label: 'accurate',
        confirmed_root_cause: 'CRAC-01 compressor trip',
        effective_steps: ['Switch to backup cooling unit'],
        verified_by_engineer: true,
        notes: 'Confirmed on site',
      },
      'idem-fb-1',
      { type: 'user', id: 'op-1' },
    );
    expect(ack.incident_id).toBe('inc-101');
    expect(ack.verified_by_engineer).toBe(true);
    const feedbackCall = deps.outbox.append.mock.calls.find(
      (call) => call[0].event_type === INCIDENT_FEEDBACK_SUBMITTED_EVENT_TYPE,
    );
    expect(feedbackCall).toBeDefined();
    expect(feedbackCall![0].event_version).toBe(1);
    expect(feedbackCall![0].payload).toMatchObject({
      incident_id: 'inc-101',
      investigation_id: 'inv-42',
      label: 'accurate',
      confirmed_root_cause: 'CRAC-01 compressor trip',
      effective_steps: ['Switch to backup cooling unit'],
      verified_by_engineer: true,
      asset_type: 'WORKLOAD',
      notes: 'Confirmed on site',
      submitted_at: '2026-12-12T10:01:00.000Z',
    });
  });

  it('submitFeedback resolves asset_type and service from asset graph snapshot when available', async () => {
    const deps = makeDeps(false);
    deps.assetGraph.getSnapshot.mockResolvedValueOnce({
      graph_version: 'g-fb',
      generated_at: '2026-12-12T10:00:00Z',
      node_count: 1,
      edge_count: 0,
      nodes: [
        {
          ref: 'workload:edge-gateway',
          kind: 'workload',
          id: 'edge-gateway',
          name: 'Edge Gateway',
          status: 'ACTIVE',
          asset_type: 'WORKLOAD',
          labels: { service_name: 'edge-gw' },
        },
      ],
      edges: [],
    });
    await deps.useCases.submitFeedback(
      'inc-101',
      {
        label: 'accurate',
        confirmed_root_cause: 'Connection pool saturation',
        verified_by_engineer: true,
      },
      'idem-fb-graph',
      { type: 'user', id: 'op-1' },
    );
    const feedbackCall = deps.outbox.append.mock.calls.find(
      (call) => call[0].event_type === INCIDENT_FEEDBACK_SUBMITTED_EVENT_TYPE,
    );
    expect(feedbackCall![0].payload).toMatchObject({
      asset_type: 'WORKLOAD',
      service: 'edge-gw',
    });
  });

  it('submitInvestigation validates and persists onset_at, timeline, rag_abstained, and citations', async () => {
    const deps = makeDeps(false);
    await deps.useCases.confirmIncident('inc-101', undefined, undefined, {
      type: 'user',
      id: 'op-1',
    });
    const parsed = parseIncidentRequest(
      submitInvestigationSchema,
      {
        investigation_id: 'inv-detail-1',
        model: 'gemini-2.5-flash',
        graph_version: 'g-1',
        status: 'ok',
        snapshot_id: 'snap-1',
        onset_at: '2026-12-12T09:59:10Z',
        timeline: [
          {
            asset_ref: 'asset:node-1',
            signal_type: 'metric',
            signal_name: 'cpu.util',
            onset_at: '2026-12-12T09:59:10Z',
            score: 0.9,
            deviation: 'z=6.10',
            observed: 94.5,
            baseline: 32.1,
          },
        ],
        rag_abstained: true,
        abstain_reason: 'No matching runbook found',
        citations: [
          {
            doc_id: 'rb-cpu-1',
            title: 'High CPU',
            source_uri: 'docs/rb-cpu-1.md',
            score: 0.88,
          },
        ],
        summary: 'CPU spike detected without matching runbook.',
        hypotheses: [],
        missing_data: [],
        checklist_draft: [],
        cost: {
          tool_calls: 2,
          prompt_tokens: 0,
          completion_tokens: 0,
          wall_clock_ms: 150,
        },
        generated_at: '2026-12-12T10:01:00Z',
      },
      'Invalid investigation payload',
    );
    const detail = await deps.useCases.submitInvestigation('inc-101', parsed, {
      type: 'service',
      id: 'sre-agent',
    });
    const stored = (detail.investigations as Array<Record<string, unknown>>)[0];
    expect(stored.onset_at).toBe('2026-12-12T09:59:10Z');
    expect(stored.rag_abstained).toBe(true);
    expect(stored.abstain_reason).toBe('No matching runbook found');
    expect((stored.timeline as Array<unknown>).length).toBe(1);
    expect(
      (stored.timeline as Array<Record<string, unknown>>)[0],
    ).toMatchObject({
      observed: 94.5,
      baseline: 32.1,
    });
    expect((stored.citations as Array<{ doc_id: string }>)[0].doc_id).toBe(
      'rb-cpu-1',
    );
  });

  it('parseIncidentRequest throws ZodValidationException mapped to RFC Problem Details', () => {
    try {
      parseIncidentRequest(
        submitFeedbackSchema,
        { label: 'invalid-label' },
        'Invalid feedback payload',
      );
      fail('Expected ZodValidationException');
    } catch (error: unknown) {
      expect((error as Error).name).toBe('ZodValidationException');
      const zodErr = (
        error as { getZodError: () => { issues: unknown[] } }
      ).getZodError();
      expect(Array.isArray(zodErr.issues)).toBe(true);
      expect(zodErr.issues.length).toBeGreaterThan(0);
    }
  });

  it('lists persisted ticket drafts for an incident and throws 404 when missing', async () => {
    const deps = makeDeps(false);
    deps.store.listTicketDraftsByIncident.mockResolvedValueOnce([
      {
        draftId: 'draft-2',
        revision: '1',
        incidentId: 'inc-101',
        title: 'Latest draft',
        description: 'Desc 2',
        assetIds: ['node-1'],
        createdAt: new Date('2026-12-12T10:05:00Z'),
      },
    ]);

    const drafts = await deps.useCases.listTicketDrafts('inc-101');
    expect(drafts).toEqual([
      {
        draft_id: 'draft-2',
        revision: '1',
        incident_id: 'inc-101',
        title: 'Latest draft',
        description: 'Desc 2',
        asset_ids: ['node-1'],
        created_at: '2026-12-12T10:05:00.000Z',
      },
    ]);

    deps.store.findById.mockResolvedValueOnce(null);
    await expect(deps.useCases.listTicketDrafts('inc-missing')).rejects.toThrow(
      'was not found',
    );
  });

  it('bulk-dismisses CANDIDATE incidents with partial-success, audit facts, SSE, and idempotency', async () => {
    const deps = makeDeps(false);
    const cand1 = candidateIncident();
    const cand2 = { ...candidateIncident(), incidentId: 'inc-102' };
    const openInc = {
      ...candidateIncident(),
      incidentId: 'inc-103',
      status: 'OPEN' as const,
    };

    const byId = new Map<string, IncidentRecord>([
      ['inc-101', cand1],
      ['inc-102', cand2],
      ['inc-103', openInc],
    ]);
    deps.store.findById.mockImplementation((id: string) =>
      Promise.resolve(byId.get(id) ?? null),
    );
    deps.store.saveIncident.mockImplementation((rec: IncidentRecord) => {
      const next = { ...rec, auditSequence: rec.auditSequence + 1 };
      byId.set(rec.incidentId, next);
      return Promise.resolve(next);
    });

    const publishSpy = jest.spyOn(deps.eventBus, 'publish');
    const savedIdem = new Map<
      string,
      {
        key: string;
        operation: string;
        payloadHash: string;
        responsePayload: Readonly<Record<string, unknown>>;
      }
    >();
    deps.store.findIdempotency.mockImplementation((k: string) =>
      Promise.resolve(savedIdem.get(k) ?? null),
    );
    deps.store.saveIdempotency.mockImplementation((rec) => {
      savedIdem.set(rec.key, rec);
      return Promise.resolve();
    });

    const res = await deps.useCases.bulkDismissIncidents(
      ['inc-101', 'inc-101', 'inc-103', 'inc-missing', 'inc-102'],
      'Alert storm false positive',
      'idem-bulk-1',
      { type: 'user', id: 'op-1' },
    );

    expect(res).toEqual({
      dismissed_incident_ids: ['inc-101', 'inc-102'],
      dismissed_count: 2,
      skipped_count: 2,
      skipped: [
        {
          incident_id: 'inc-103',
          code: 'STATE_CONFLICT',
          message: 'Cannot transition Incident from OPEN to DISMISSED',
        },
        {
          incident_id: 'inc-missing',
          code: 'NOT_FOUND',
          message: 'Incident "inc-missing" was not found',
        },
      ],
    });
    expect(publishSpy).toHaveBeenCalledTimes(2);
    expect(deps.outbox.append).toHaveBeenCalledTimes(2);

    const replay = await deps.useCases.bulkDismissIncidents(
      ['inc-101', 'inc-103', 'inc-missing', 'inc-102'],
      'Alert storm false positive',
      'idem-bulk-1',
      { type: 'user', id: 'op-1' },
    );
    expect(replay).toEqual(res);
    expect(publishSpy).toHaveBeenCalledTimes(2);

    await expect(
      deps.useCases.bulkDismissIncidents(
        ['inc-101'],
        'Different reason',
        'idem-bulk-1',
        { type: 'user', id: 'op-1' },
      ),
    ).rejects.toThrow('Idempotency-Key');
  });
});

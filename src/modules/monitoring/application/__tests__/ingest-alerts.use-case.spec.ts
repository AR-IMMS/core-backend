import type {
  AssetGraphQueriesPort,
  TelemetryTargetHint,
} from '@modules/asset-topology';
import type {
  CorrelatableAlertInput,
  CorrelateAlertResult,
  IncidentAlertCorrelatorPort,
  IncidentCommittedEvent,
} from '@modules/incidents';
import type {
  OutboxWriterPort,
  UnitOfWorkContext,
  UnitOfWorkPort,
} from '@platform/events';
import { mapGrafanaWebhookToAlertBatch } from '../../presentation/grafana-alert.mapper';
import type {
  MonitoringAlertStorePort,
  UpsertAlertInput,
  UpsertAlertResult,
  WebhookIdempotencyRecord,
} from '../monitoring-alert-store.port';
import {
  AlertIdempotencyConflictError,
  IngestAlertsUseCase,
} from '../ingest-alerts.use-case';

const NOW = new Date('2026-12-12T10:15:00.000Z');
const DUMMY_CONTEXT = {} as UnitOfWorkContext;

function createHarness(windowEvaluator?: {
  evaluateSuppression: jest.Mock;
  recordSuppressedAlerts?: jest.Mock;
}) {
  const upsertAlertMock = jest.fn<
    Promise<UpsertAlertResult>,
    [UpsertAlertInput, UnitOfWorkContext]
  >((input: UpsertAlertInput) =>
    Promise.resolve({
      deduplicated: false,
      alert: {
        alertId: input.alertId,
        source: input.source ?? 'grafana',
        fingerprint: input.fingerprint,
        ruleUid: input.ruleUid,
        signalClass: input.signalClass,
        assetRef: input.assetRef,
        linkStatus: input.linkStatus,
        suppressed: Boolean(input.suppressed),
        suppressionReason: input.suppressionReason ?? null,
        incidentId: input.incidentId,
        suppressionState: input.suppressionState,
        suppressedByWindowId: input.suppressedByWindowId,
        siteId: input.siteId,
        roomId: input.roomId,
        rackId: input.rackId,
        severity: input.severity,
        status: input.status,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        lastSeenAt: input.lastSeenAt,
        occurrenceCount: 1,
        labels: input.labels,
        auditSequence: 1,
      },
    }),
  );
  const findWebhookIdempotencyMock = jest
    .fn<
      Promise<WebhookIdempotencyRecord | null>,
      [string, UnitOfWorkContext?]
    >()
    .mockResolvedValue(null);
  const saveWebhookIdempotencyMock = jest
    .fn<Promise<void>, [WebhookIdempotencyRecord, UnitOfWorkContext]>()
    .mockResolvedValue(undefined);

  const resolveSuppressedAlertMock = jest
    .fn<
      Promise<UpsertAlertResult['alert'] | null>,
      [UpsertAlertInput, UnitOfWorkContext]
    >()
    .mockResolvedValue(null);

  const store: jest.Mocked<MonitoringAlertStorePort> = {
    upsertAlert: upsertAlertMock,
    resolveSuppressedAlert: resolveSuppressedAlertMock,
    attachIncidentId: jest.fn().mockResolvedValue(undefined),
    listFiringAlertsByWindow: jest.fn().mockResolvedValue([]),
    updateAlertSuppression: jest.fn(),
    listAlerts: jest.fn(),
    findWebhookIdempotency: findWebhookIdempotencyMock,
    saveWebhookIdempotency: saveWebhookIdempotencyMock,
  };

  const resolveTelemetryTargetMock = jest.fn((hint: TelemetryTargetHint) => {
    if (hint.node_id === 'rack-01-node-maint') {
      return Promise.resolve({
        link_status: 'LINKED' as const,
        asset_ref: 'asset:rack-01-node-maint' as const,
        graph_version: 'agv1_test',
        match_reason: 'node_id' as const,
        target_lifecycle_state: 'MAINTENANCE' as const,
        correlation_scope_key: 'scope:asset:rack-01-node-maint',
      });
    }
    if (hint.node_id === 'node-rack-b') {
      return Promise.resolve({
        link_status: 'LINKED' as const,
        asset_ref: 'asset:node-rack-b' as const,
        graph_version: 'agv1_test',
        match_reason: 'node_id' as const,
        target_lifecycle_state: 'ACTIVE' as const,
        correlation_scope_key: 'scope:rack:rack-b1',
      });
    }
    if (hint.service_name === 'edge-worker' || hint.node_id === 'node-rack-a') {
      return Promise.resolve({
        link_status: 'LINKED' as const,
        asset_ref: 'workload:edge-worker' as const,
        graph_version: 'agv1_test',
        match_reason: 'workload_service' as const,
        target_lifecycle_state: 'ACTIVE' as const,
        correlation_scope_key: 'scope:rack:rack-a1',
      });
    }
    return Promise.resolve({
      link_status: 'UNRESOLVED' as const,
      asset_ref: null,
      graph_version: 'agv1_test',
      match_reason: null,
    });
  });

  const assetGraph: jest.Mocked<AssetGraphQueriesPort> = {
    getSnapshot: jest.fn(),
    computeBlastRadius: jest.fn(),
    resolveAndComputeBlastRadius: jest.fn(),
    computeUndirectedDistance: jest.fn(),
    computeCausalDistance: jest.fn(),
    resolveLocationScope: jest.fn(),
    resolveTelemetryTarget: resolveTelemetryTargetMock,
  };

  let evSeq = 0;
  const correlateAlertMock = jest.fn<
    Promise<CorrelateAlertResult>,
    [CorrelatableAlertInput, UnitOfWorkContext]
  >((alert) => {
    if (alert.status === 'resolved' && alert.fingerprint === 'fp-orphan') {
      return Promise.resolve({
        incidentId: null,
        created: false,
        recoveryTriggered: false,
        disposition: 'IGNORED_ORPHAN_RESOLVED',
        pendingEvents: [],
      });
    }
    const incidentId =
      alert.linkStatus === 'LINKED' ? 'inc-linked-1' : 'inc-unresolved-1';
    const ev: IncidentCommittedEvent = {
      seq: ++evSeq,
      eventId: `ev-${evSeq}`,
      type: 'incident.candidate_created',
      incidentId,
      occurredAt: NOW,
      payload: { status: 'CANDIDATE' },
    };
    return Promise.resolve({
      incidentId,
      created: true,
      recoveryTriggered: false,
      disposition: 'CREATED',
      pendingEvents: [ev],
    });
  });

  const publishCommittedEventsMock = jest.fn<
    void,
    [readonly IncidentCommittedEvent[]]
  >();

  const correlator: jest.Mocked<IncidentAlertCorrelatorPort> = {
    correlateAlert: correlateAlertMock,
    publishCommittedEvents: publishCommittedEventsMock,
  };

  const unitOfWorkRunMock = jest.fn(
    (op: (ctx: UnitOfWorkContext) => Promise<unknown>) => op(DUMMY_CONTEXT),
  );
  const unitOfWork: UnitOfWorkPort = {
    run: unitOfWorkRunMock as UnitOfWorkPort['run'],
  };
  const appendMock = jest.fn().mockResolvedValue(undefined);
  const outbox: jest.Mocked<OutboxWriterPort> = {
    append: appendMock,
  };
  let seq = 0;
  const useCase = new IngestAlertsUseCase(
    store,
    assetGraph,
    correlator,
    unitOfWork,
    outbox,
    () => NOW,
    () => `id-${++seq}`,
    windowEvaluator,
  );
  return {
    useCase,
    resolveTelemetryTargetMock,
    upsertAlertMock,
    resolveSuppressedAlertMock,
    correlateAlertMock,
    publishCommittedEventsMock,
    unitOfWorkRunMock,
    findWebhookIdempotencyMock,
    saveWebhookIdempotencyMock,
    appendMock,
  };
}

describe('IngestAlertsUseCase', () => {
  it('handles multi-source batches (Grafana mapper + anomaly_detector) through one pipeline', async () => {
    const { useCase, upsertAlertMock, publishCommittedEventsMock, appendMock } =
      createHarness();

    const grafanaBatch = mapGrafanaWebhookToAlertBatch(
      {
        status: 'firing',
        receiver: 'ar-imms-core-webhook',
        alerts: [
          {
            status: 'firing',
            fingerprint: 'fp-worker-01',
            startsAt: '2026-12-12T10:10:00Z',
            endsAt: '0001-01-01T00:00:00Z',
            labels: {
              alertname: 'WorkloadMemoryHigh',
              service_name: 'edge-worker',
              severity: 'high',
              signal_class: 'metric',
            },
          },
          {
            status: 'firing',
            fingerprint: 'fp-unknown-01',
            startsAt: '2026-12-12T10:11:00Z',
            labels: {
              alertname: 'HostCpuSaturation',
              host_name: 'unregistered-host',
              severity: 'critical',
            },
          },
        ],
      },
      { now: NOW },
    );

    const resGrafana = await useCase.execute(grafanaBatch);
    expect(resGrafana).toEqual({
      received: 2,
      deduplicated: 0,
      linked: 1,
      unresolved: 1,
      suppressed: 0,
      ignored: 0,
      affected_incident_ids: ['inc-linked-1', 'inc-unresolved-1'],
    });
    expect(upsertAlertMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        source: 'grafana',
        assetRef: 'workload:edge-worker',
        endsAt: null,
      }),
      DUMMY_CONTEXT,
    );
    expect(publishCommittedEventsMock).toHaveBeenCalledTimes(1);
    expect(appendMock).toHaveBeenCalledTimes(1);

    const resAnomaly = await useCase.execute({
      source: 'anomaly_detector',
      sourceInstance: 'dp-zscore',
      alerts: [
        {
          fingerprint: 'fp-anom-1',
          ruleUid: 'zscore_cpu_spike',
          signalClass: 'anomaly',
          severity: 'HIGH',
          status: 'firing',
          startsAt: NOW,
          endsAt: null,
          labels: { node_id: 'node-rack-b' },
          targetHint: { node_id: 'node-rack-b' },
        },
      ],
    });
    expect(resAnomaly.linked).toBe(1);
    expect(upsertAlertMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'anomaly_detector' }),
      DUMMY_CONTEXT,
    );
  });

  it('persists suppressed MAINTENANCE alerts with suppressionState=ASSET_MAINTENANCE without correlating and ignores orphan resolved alerts', async () => {
    const {
      useCase,
      upsertAlertMock,
      correlateAlertMock,
      publishCommittedEventsMock,
    } = createHarness();

    const maintAlert = {
      source: 'grafana' as const,
      alerts: [
        {
          fingerprint: 'fp-maint-1',
          ruleUid: 'arimms_node_unreachable',
          signalClass: 'availability' as const,
          severity: 'CRITICAL' as const,
          status: 'firing' as const,
          startsAt: NOW,
          endsAt: null,
          labels: { node_id: 'rack-01-node-maint' },
          targetHint: { node_id: 'rack-01-node-maint' },
        },
      ],
    };

    const maintRes = await useCase.execute(maintAlert);
    expect(maintRes).toEqual({
      received: 1,
      deduplicated: 0,
      linked: 1,
      unresolved: 0,
      suppressed: 1,
      ignored: 0,
      affected_incident_ids: [],
    });
    expect(upsertAlertMock).toHaveBeenCalledTimes(1);
    expect(upsertAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        fingerprint: 'fp-maint-1',
        assetRef: 'asset:rack-01-node-maint',
        linkStatus: 'LINKED',
        suppressed: true,
        suppressionReason: 'MAINTENANCE',
        suppressionState: 'ASSET_MAINTENANCE',
        suppressedByWindowId: null,
        incidentId: null,
      }),
      DUMMY_CONTEXT,
    );
    expect(correlateAlertMock).not.toHaveBeenCalled();

    upsertAlertMock.mockResolvedValueOnce({
      deduplicated: true,
      alert: {
        alertId: 'alt-existing',
        source: 'grafana',
        fingerprint: 'fp-maint-1',
        ruleUid: 'arimms_node_unreachable',
        signalClass: 'availability',
        assetRef: 'asset:rack-01-node-maint',
        linkStatus: 'LINKED',
        suppressed: true,
        suppressionReason: 'MAINTENANCE',
        suppressionState: 'ASSET_MAINTENANCE',
        suppressedByWindowId: null,
        siteId: null,
        roomId: null,
        rackId: null,
        incidentId: null,
        severity: 'CRITICAL',
        status: 'firing',
        startsAt: NOW,
        endsAt: null,
        lastSeenAt: NOW,
        occurrenceCount: 2,
        labels: { node_id: 'rack-01-node-maint' },
        auditSequence: 2,
      },
    });
    const maintDupRes = await useCase.execute(maintAlert);
    expect(maintDupRes).toEqual({
      received: 1,
      deduplicated: 1,
      linked: 1,
      unresolved: 0,
      suppressed: 1,
      ignored: 0,
      affected_incident_ids: [],
    });
    expect(correlateAlertMock).not.toHaveBeenCalled();

    upsertAlertMock.mockClear();
    const orphanRes = await useCase.execute({
      source: 'grafana',
      alerts: [
        {
          fingerprint: 'fp-orphan',
          ruleUid: 'arimms_node_unreachable',
          signalClass: 'availability',
          severity: 'HIGH',
          status: 'resolved',
          startsAt: NOW,
          endsAt: NOW,
          labels: { node_id: 'node-rack-a' },
          targetHint: { node_id: 'node-rack-a' },
        },
      ],
    });
    expect(orphanRes).toEqual({
      received: 1,
      deduplicated: 0,
      linked: 0,
      unresolved: 0,
      suppressed: 0,
      ignored: 1,
      affected_incident_ids: [],
    });
    expect(upsertAlertMock).not.toHaveBeenCalled();
    expect(publishCommittedEventsMock).not.toHaveBeenCalled();
  });

  it('handles resolved alerts during MAINTENANCE for active incident, suppressed firing, and orphan cases', async () => {
    const {
      useCase,
      upsertAlertMock,
      resolveSuppressedAlertMock,
      correlateAlertMock,
    } = createHarness();

    // Case 1: resolved during MAINTENANCE matching a pre-maintenance open incident
    const activeResolved = await useCase.execute({
      source: 'grafana',
      alerts: [
        {
          fingerprint: 'fp-pre-maint',
          ruleUid: 'arimms_node_unreachable',
          signalClass: 'availability',
          severity: 'CRITICAL',
          status: 'resolved',
          startsAt: NOW,
          endsAt: NOW,
          labels: { node_id: 'rack-01-node-maint' },
          targetHint: { node_id: 'rack-01-node-maint' },
        },
      ],
    });
    expect(activeResolved).toEqual({
      received: 1,
      deduplicated: 0,
      linked: 1,
      unresolved: 0,
      suppressed: 0,
      ignored: 0,
      affected_incident_ids: ['inc-linked-1'],
    });
    expect(correlateAlertMock).toHaveBeenCalledTimes(1);
    expect(upsertAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        fingerprint: 'fp-pre-maint',
        status: 'resolved',
        suppressed: false,
        suppressionReason: null,
      }),
      DUMMY_CONTEXT,
    );
    expect(resolveSuppressedAlertMock).not.toHaveBeenCalled();

    // Case 2: resolved during MAINTENANCE closing an existing suppressed firing alert (no open incident)
    upsertAlertMock.mockClear();
    correlateAlertMock.mockClear();
    resolveSuppressedAlertMock.mockResolvedValueOnce({
      alertId: 'alt-sup-open',
      source: 'grafana',
      fingerprint: 'fp-orphan',
      ruleUid: 'arimms_node_unreachable',
      signalClass: 'availability',
      assetRef: 'asset:rack-01-node-maint',
      linkStatus: 'LINKED',
      suppressed: true,
      suppressionReason: 'MAINTENANCE',
      suppressionState: 'ASSET_MAINTENANCE',
      suppressedByWindowId: null,
      siteId: null,
      roomId: null,
      rackId: null,
      incidentId: null,
      severity: 'CRITICAL',
      status: 'resolved',
      startsAt: NOW,
      endsAt: NOW,
      lastSeenAt: NOW,
      occurrenceCount: 2,
      labels: { node_id: 'rack-01-node-maint' },
      auditSequence: 2,
    });
    const closedSuppressed = await useCase.execute({
      source: 'grafana',
      alerts: [
        {
          fingerprint: 'fp-orphan',
          ruleUid: 'arimms_node_unreachable',
          signalClass: 'availability',
          severity: 'CRITICAL',
          status: 'resolved',
          startsAt: NOW,
          endsAt: NOW,
          labels: { node_id: 'rack-01-node-maint' },
          targetHint: { node_id: 'rack-01-node-maint' },
        },
      ],
    });
    expect(closedSuppressed).toEqual({
      received: 1,
      deduplicated: 1,
      linked: 1,
      unresolved: 0,
      suppressed: 1,
      ignored: 0,
      affected_incident_ids: [],
    });
    expect(resolveSuppressedAlertMock).toHaveBeenCalledTimes(1);
    expect(upsertAlertMock).not.toHaveBeenCalled();

    // Case 3: orphan resolved during MAINTENANCE (no open incident, no suppressed firing alert)
    resolveSuppressedAlertMock.mockClear();
    resolveSuppressedAlertMock.mockResolvedValueOnce(null);
    const orphanMaint = await useCase.execute({
      source: 'grafana',
      alerts: [
        {
          fingerprint: 'fp-orphan',
          ruleUid: 'arimms_node_unreachable',
          signalClass: 'availability',
          severity: 'CRITICAL',
          status: 'resolved',
          startsAt: NOW,
          endsAt: NOW,
          labels: { node_id: 'rack-01-node-maint' },
          targetHint: { node_id: 'rack-01-node-maint' },
        },
      ],
    });
    expect(orphanMaint).toEqual({
      received: 1,
      deduplicated: 0,
      linked: 0,
      unresolved: 0,
      suppressed: 0,
      ignored: 1,
      affected_incident_ids: [],
    });
    expect(resolveSuppressedAlertMock).toHaveBeenCalledTimes(1);
    expect(upsertAlertMock).not.toHaveBeenCalled();
  });

  it('runs independent partitions concurrently without cross-blocking while serializing same partition', async () => {
    const { useCase, unitOfWorkRunMock } = createHarness();

    const completionOrder: string[] = [];
    let rackAInFlight = 0;
    let maxRackAInFlight = 0;

    unitOfWorkRunMock.mockImplementation(async (op) => {
      const res = (await op(DUMMY_CONTEXT)) as {
        affected_incident_ids: string[];
      };
      return res;
    });

    // Override resolveTelemetryTarget to distinguish rack-a vs rack-b timing cleanly via correlateAlert
    const {
      useCase: uc2,
      unitOfWorkRunMock: uow2,
      correlateAlertMock: corr2,
    } = createHarness();
    corr2.mockImplementation(async (alert) => {
      if (alert.correlationScopeKey === 'scope:rack:rack-a1') {
        rackAInFlight += 1;
        maxRackAInFlight = Math.max(maxRackAInFlight, rackAInFlight);
        await new Promise((r) => setTimeout(r, 40));
        rackAInFlight -= 1;
        completionOrder.push(`A:${alert.fingerprint}`);
      } else {
        completionOrder.push(`B:${alert.fingerprint}`);
      }
      return {
        incidentId: 'inc-1',
        created: true,
        recoveryTriggered: false,
        disposition: 'CREATED',
        pendingEvents: [],
      };
    });
    uow2.mockImplementation((op) => op(DUMMY_CONTEXT));

    await Promise.all([
      uc2.execute({
        source: 'grafana',
        alerts: [
          {
            fingerprint: 'fp-a1',
            ruleUid: 'r1',
            signalClass: 'metric',
            severity: 'HIGH',
            status: 'firing',
            startsAt: NOW,
            endsAt: null,
            labels: { node_id: 'node-rack-a' },
            targetHint: { node_id: 'node-rack-a' },
          },
        ],
      }),
      uc2.execute({
        source: 'grafana',
        alerts: [
          {
            fingerprint: 'fp-a2',
            ruleUid: 'r1',
            signalClass: 'metric',
            severity: 'HIGH',
            status: 'firing',
            startsAt: NOW,
            endsAt: null,
            labels: { node_id: 'node-rack-a' },
            targetHint: { node_id: 'node-rack-a' },
          },
        ],
      }),
      uc2.execute({
        source: 'grafana',
        alerts: [
          {
            fingerprint: 'fp-b1',
            ruleUid: 'r1',
            signalClass: 'metric',
            severity: 'HIGH',
            status: 'firing',
            startsAt: NOW,
            endsAt: null,
            labels: { node_id: 'node-rack-b' },
            targetHint: { node_id: 'node-rack-b' },
          },
        ],
      }),
    ]);

    expect(maxRackAInFlight).toBe(1);
    // Rack B must finish BEFORE both slow Rack A transactions complete
    expect(completionOrder[0]).toBe('B:fp-b1');
    expect(useCase).toBeDefined();
    expect(unitOfWorkRunMock).toBeDefined();
  });

  it('publishes SSE events strictly post-commit and handles rollback/retry and E11000', async () => {
    const {
      useCase,
      unitOfWorkRunMock,
      publishCommittedEventsMock,
      findWebhookIdempotencyMock,
      saveWebhookIdempotencyMock,
    } = createHarness();

    const savedIdempotency = new Map<string, WebhookIdempotencyRecord>();
    findWebhookIdempotencyMock.mockImplementation((key: string) =>
      Promise.resolve(savedIdempotency.get(key) ?? null),
    );
    saveWebhookIdempotencyMock.mockImplementation((record) => {
      savedIdempotency.set(record.key, record);
      return Promise.resolve();
    });

    // 1. Rollback: 0 SSE events published
    unitOfWorkRunMock.mockImplementationOnce(async (op) => {
      await op(DUMMY_CONTEXT);
      throw new Error('tx_abort');
    });
    await expect(
      useCase.execute({
        source: 'grafana',
        alerts: [
          {
            fingerprint: 'fp-rb',
            ruleUid: 'r1',
            signalClass: 'metric',
            severity: 'HIGH',
            status: 'firing',
            startsAt: NOW,
            endsAt: null,
            labels: { node_id: 'node-rack-a' },
            targetHint: { node_id: 'node-rack-a' },
          },
        ],
      }),
    ).rejects.toThrow('tx_abort');
    expect(publishCommittedEventsMock).not.toHaveBeenCalled();

    // 2. withTransaction retry: attempt 1 discarded, attempt 2 commits -> published once
    unitOfWorkRunMock.mockImplementationOnce(async (op) => {
      await op(DUMMY_CONTEXT);
      return op(DUMMY_CONTEXT);
    });
    await useCase.execute({
      source: 'grafana',
      idempotencyKey: 'idem-retry-ok',
      alerts: [
        {
          fingerprint: 'fp-retry-ok',
          ruleUid: 'r1',
          signalClass: 'metric',
          severity: 'HIGH',
          status: 'firing',
          startsAt: NOW,
          endsAt: null,
          labels: { node_id: 'node-rack-a' },
          targetHint: { node_id: 'node-rack-a' },
        },
      ],
    });
    expect(publishCommittedEventsMock).toHaveBeenCalledTimes(1);
    expect(publishCommittedEventsMock.mock.calls[0]?.[0]).toHaveLength(1);

    // 3. E11000 conflict throws AlertIdempotencyConflictError without publishing SSE
    const dupErr = Object.assign(new Error('E11000 duplicate key'), {
      code: 11000,
    });
    const firstHash = savedIdempotency.get('idem-retry-ok')!.payloadHash;
    findWebhookIdempotencyMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        key: 'idem-race-conflict',
        payloadHash: firstHash,
        result: savedIdempotency.get('idem-retry-ok')!.result,
      });
    unitOfWorkRunMock.mockRejectedValueOnce(dupErr);

    await expect(
      useCase.execute({
        source: 'grafana',
        idempotencyKey: 'idem-race-conflict',
        alerts: [
          {
            fingerprint: 'fp-different',
            ruleUid: 'r1',
            signalClass: 'metric',
            severity: 'HIGH',
            status: 'firing',
            startsAt: NOW,
            endsAt: null,
            labels: { node_id: 'node-rack-a' },
            targetHint: { node_id: 'node-rack-a' },
          },
        ],
      }),
    ).rejects.toBeInstanceOf(AlertIdempotencyConflictError);
    expect(publishCommittedEventsMock).toHaveBeenCalledTimes(1);
  });

  it('reuses cached result for identical Idempotency-Key + payload and rejects different payload', async () => {
    const {
      useCase,
      unitOfWorkRunMock,
      findWebhookIdempotencyMock,
      saveWebhookIdempotencyMock,
    } = createHarness();

    const savedIdempotency = new Map<string, WebhookIdempotencyRecord>();
    findWebhookIdempotencyMock.mockImplementation((key: string) =>
      Promise.resolve(savedIdempotency.get(key) ?? null),
    );
    saveWebhookIdempotencyMock.mockImplementation((record) => {
      savedIdempotency.set(record.key, record);
      return Promise.resolve();
    });

    const first = await useCase.execute({
      source: 'grafana',
      idempotencyKey: 'idem-precheck-1',
      alerts: [
        {
          fingerprint: 'fp-same',
          ruleUid: 'r1',
          signalClass: 'metric',
          severity: 'HIGH',
          status: 'firing',
          startsAt: NOW,
          endsAt: null,
          labels: { node_id: 'node-rack-a' },
          targetHint: { node_id: 'node-rack-a' },
        },
      ],
    });
    expect(unitOfWorkRunMock).toHaveBeenCalledTimes(1);

    const replay = await useCase.execute({
      source: 'grafana',
      idempotencyKey: 'idem-precheck-1',
      alerts: [
        {
          fingerprint: 'fp-same',
          ruleUid: 'r1',
          signalClass: 'metric',
          severity: 'HIGH',
          status: 'firing',
          startsAt: NOW,
          endsAt: null,
          labels: { node_id: 'node-rack-a' },
          targetHint: { node_id: 'node-rack-a' },
        },
      ],
    });
    expect(replay).toEqual(first);
    expect(unitOfWorkRunMock).toHaveBeenCalledTimes(1);

    await expect(
      useCase.execute({
        source: 'grafana',
        idempotencyKey: 'idem-precheck-1',
        alerts: [
          {
            fingerprint: 'fp-changed',
            ruleUid: 'r1',
            signalClass: 'metric',
            severity: 'HIGH',
            status: 'firing',
            startsAt: NOW,
            endsAt: null,
            labels: { node_id: 'node-rack-a' },
            targetHint: { node_id: 'node-rack-a' },
          },
        ],
      }),
    ).rejects.toBeInstanceOf(AlertIdempotencyConflictError);
  });

  it('suppresses alerts under an active Maintenance Window without correlating, while ASSET_MAINTENANCE takes precedence', async () => {
    const evaluateSuppression = jest.fn().mockResolvedValue({
      decision: 'SUPPRESSED' as const,
      windowId: 'win-sched-1',
    });
    const { useCase, upsertAlertMock, correlateAlertMock } = createHarness({
      evaluateSuppression,
    });

    const summary = await useCase.execute({
      source: 'grafana',
      alerts: [
        {
          fingerprint: 'fp-win',
          ruleUid: 'r1',
          signalClass: 'metric',
          severity: 'HIGH',
          status: 'firing',
          startsAt: NOW,
          endsAt: null,
          labels: { node_id: 'node-rack-b' },
          targetHint: { node_id: 'node-rack-b' },
        },
        {
          fingerprint: 'fp-phys',
          ruleUid: 'r1',
          signalClass: 'metric',
          severity: 'HIGH',
          status: 'firing',
          startsAt: NOW,
          endsAt: null,
          labels: { node_id: 'rack-01-node-maint' },
          targetHint: { node_id: 'rack-01-node-maint' },
        },
      ],
    });

    expect(summary).toEqual({
      received: 2,
      deduplicated: 0,
      linked: 2,
      unresolved: 0,
      suppressed: 2,
      ignored: 0,
      affected_incident_ids: [],
    });
    expect(evaluateSuppression).toHaveBeenCalledTimes(1);
    expect(upsertAlertMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        fingerprint: 'fp-win',
        suppressionState: 'SCHEDULED_WINDOW',
        suppressedByWindowId: 'win-sched-1',
      }),
      DUMMY_CONTEXT,
    );
    expect(upsertAlertMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        fingerprint: 'fp-phys',
        suppressionState: 'ASSET_MAINTENANCE',
        suppressedByWindowId: null,
      }),
      DUMMY_CONTEXT,
    );
    expect(correlateAlertMock).not.toHaveBeenCalled();
  });

  it('records suppressed alert counts per window for non-deduplicated SCHEDULED_WINDOW alerts only', async () => {
    const evaluateSuppression = jest.fn().mockResolvedValue({
      decision: 'SUPPRESSED' as const,
      windowId: 'win-sched-1',
    });
    const recordSuppressedAlerts = jest.fn().mockResolvedValue(undefined);
    const { useCase, upsertAlertMock } = createHarness({
      evaluateSuppression,
      recordSuppressedAlerts,
    });

    const toUpsertResult = (
      input: UpsertAlertInput,
      deduplicated: boolean,
    ): UpsertAlertResult => ({
      deduplicated,
      alert: {
        alertId: input.alertId,
        source: input.source ?? 'grafana',
        fingerprint: input.fingerprint,
        ruleUid: input.ruleUid,
        signalClass: input.signalClass,
        assetRef: input.assetRef,
        linkStatus: input.linkStatus,
        suppressed: Boolean(input.suppressed),
        suppressionReason: input.suppressionReason ?? null,
        incidentId: input.incidentId,
        suppressionState: input.suppressionState,
        suppressedByWindowId: input.suppressedByWindowId,
        siteId: input.siteId,
        roomId: input.roomId,
        rackId: input.rackId,
        severity: input.severity,
        status: input.status,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        lastSeenAt: input.lastSeenAt,
        occurrenceCount: deduplicated ? 2 : 1,
        labels: input.labels,
        auditSequence: 1,
      },
    });
    upsertAlertMock
      .mockImplementationOnce((alert: UpsertAlertInput) =>
        Promise.resolve(toUpsertResult(alert, false)),
      )
      .mockImplementationOnce((alert: UpsertAlertInput) =>
        Promise.resolve(toUpsertResult(alert, true)),
      );

    const summary = await useCase.execute({
      source: 'grafana',
      alerts: [
        {
          fingerprint: 'fp-win-new',
          ruleUid: 'r1',
          signalClass: 'metric',
          severity: 'HIGH',
          status: 'firing',
          startsAt: NOW,
          endsAt: null,
          labels: { node_id: 'node-rack-b' },
          targetHint: { node_id: 'node-rack-b' },
        },
        {
          fingerprint: 'fp-win-dup',
          ruleUid: 'r2',
          signalClass: 'metric',
          severity: 'HIGH',
          status: 'firing',
          startsAt: NOW,
          endsAt: null,
          labels: { node_id: 'node-rack-b' },
          targetHint: { node_id: 'node-rack-b' },
        },
      ],
    });

    expect(summary.suppressed).toBe(2);
    expect(summary.deduplicated).toBe(1);
    expect(recordSuppressedAlerts).toHaveBeenCalledTimes(1);
    expect(recordSuppressedAlerts).toHaveBeenCalledWith(
      'win-sched-1',
      1,
      DUMMY_CONTEXT,
    );
  });
});

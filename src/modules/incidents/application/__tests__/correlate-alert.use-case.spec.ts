import type { AssetGraphQueriesPort, AssetRef } from '@modules/asset-topology';
import type { OutboxWriterPort, UnitOfWorkContext } from '@platform/events';
import type {
  CorrelatableAlertInput,
  PairwiseAdjudicatorPort,
} from '../../contracts/incident-correlator.contract';
import type {
  IncidentEventRecord,
  IncidentRecord,
} from '../../domain/incident';
import { CorrelateAlertUseCase } from '../correlate-alert.use-case';
import { IncidentEventBusService } from '../incident-event-bus.service';
import type { IncidentStorePort } from '../incident-store.port';

const NOW = new Date('2026-12-12T10:15:00.000Z');
const DUMMY_CONTEXT = {} as UnitOfWorkContext;

function createHarness() {
  const incidents: IncidentRecord[] = [];
  let eventSeq = 0;

  const acquireCorrelationLockMock = jest.fn().mockResolvedValue(undefined);
  const saveIncidentMock = jest.fn<
    Promise<IncidentRecord>,
    [IncidentRecord, UnitOfWorkContext]
  >((record) => {
    const idx = incidents.findIndex(
      (item) => item.incidentId === record.incidentId,
    );
    if (idx >= 0) {
      incidents[idx] = record;
    } else {
      incidents.push(record);
    }
    return Promise.resolve(record);
  });

  const store: jest.Mocked<IncidentStorePort> = {
    acquireCorrelationLock: acquireCorrelationLockMock,
    findById: jest.fn((id: string) =>
      Promise.resolve(incidents.find((item) => item.incidentId === id) ?? null),
    ),
    findByAlertFingerprint: jest.fn((fp: string) =>
      Promise.resolve(
        incidents.find(
          (item) =>
            item.status !== 'DISMISSED' &&
            item.status !== 'CLOSED' &&
            item.alerts.some((a) => a.fingerprint === fp),
        ) ?? null,
      ),
    ),
    findActiveWithinWindow: jest.fn((cutoff: Date) =>
      Promise.resolve(
        incidents.filter(
          (item) =>
            item.status !== 'DISMISSED' &&
            item.status !== 'CLOSED' &&
            item.lastAlertAt >= cutoff,
        ),
      ),
    ),
    listIncidents: jest.fn(),
    saveIncident: saveIncidentMock,
    saveTicketDraft: jest.fn(),
    findTicketDraft: jest.fn(),
    listTicketDraftsByIncident: jest.fn().mockResolvedValue([]),
    appendEvent: jest.fn<
      Promise<IncidentEventRecord>,
      [Parameters<IncidentStorePort['appendEvent']>[0], UnitOfWorkContext]
    >((event) =>
      Promise.resolve({
        seq: ++eventSeq,
        ...event,
      }),
    ),
    listEventsAfter: jest.fn().mockResolvedValue([]),
    findIdempotency: jest.fn().mockResolvedValue(null),
    saveIdempotency: jest.fn().mockResolvedValue(undefined),
  };

  const assetGraph: jest.Mocked<AssetGraphQueriesPort> = {
    getSnapshot: jest.fn().mockResolvedValue({
      graph_version: 'agv1_test',
      generated_at: NOW.toISOString(),
      node_count: 0,
      edge_count: 0,
      nodes: [],
      edges: [],
    }),
    computeBlastRadius: jest.fn(),
    resolveAndComputeBlastRadius: jest.fn(),
    resolveTelemetryTarget: jest.fn(),
    computeUndirectedDistance: jest.fn(),
    computeCausalDistance: jest.fn<
      Promise<number | null>,
      [AssetRef, AssetRef, number?]
    >((refA, refB) => {
      if (refA === refB) return Promise.resolve(0);
      const pair = [refA, refB].sort().join('<->');
      if (pair === 'workload:edge-gateway<->workload:edge-worker') {
        return Promise.resolve(1);
      }
      if (pair === 'asset:node-1<->workload:edge-worker') {
        return Promise.resolve(1);
      }
      if (pair === 'asset:node-1<->rack:rack-a1') {
        return Promise.resolve(1);
      }
      if (pair === 'asset:node-2<->rack:rack-a1') {
        return Promise.resolve(1);
      }
      if (pair === 'rack:rack-a1<->workload:edge-worker') {
        return Promise.resolve(2);
      }
      return Promise.resolve(null);
    }),
    resolveLocationScope: jest.fn().mockResolvedValue({
      site_id: 'site-dc-main',
      room_id: 'room-hall-a',
    }),
  };

  const adjudicator: PairwiseAdjudicatorPort = {
    adjudicate: jest.fn().mockResolvedValue({
      shouldMerge: false,
      confidence: 1,
      reason: 'deterministic_only_mvp',
    }),
  };

  const outbox: jest.Mocked<OutboxWriterPort> = {
    append: jest.fn().mockResolvedValue(undefined),
  };

  const eventBus = new IncidentEventBusService(store);
  const publishSpy = jest.spyOn(eventBus, 'publish');

  let idSeq = 0;
  const useCase = new CorrelateAlertUseCase(
    store,
    assetGraph,
    adjudicator,
    outbox,
    eventBus,
    undefined,
    () => NOW,
    () => `seq-${++idSeq}`,
  );

  return {
    useCase,
    incidents,
    store,
    acquireCorrelationLockMock,
    saveIncidentMock,
    outbox,
    publishSpy,
  };
}

function makeAlert(
  overrides: Partial<CorrelatableAlertInput> = {},
): CorrelatableAlertInput {
  return {
    alertId: 'alt-1',
    fingerprint: 'fp-1',
    ruleUid: 'arimms_workload_memory_high',
    signalClass: 'metric',
    assetRef: 'workload:edge-worker',
    linkStatus: 'LINKED',
    severity: 'HIGH',
    status: 'firing',
    startsAt: NOW,
    endsAt: null,
    lastSeenAt: NOW,
    occurrenceCount: 1,
    labels: { alertname: 'WorkloadMemoryHigh', service_name: 'edge-worker' },
    ...overrides,
  };
}

describe('CorrelateAlertUseCase', () => {
  it('groups LINKED alerts within d <= 2 into one CANDIDATE and isolates distant/unresolved alerts', async () => {
    const { useCase, incidents } = createHarness();

    const first = await useCase.correlateAlert(makeAlert(), DUMMY_CONTEXT);
    expect(first).toMatchObject({
      incidentId: 'inc-seq-1',
      created: true,
      recoveryTriggered: false,
      disposition: 'CREATED',
    });

    const second = await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-2',
        fingerprint: 'fp-2',
        assetRef: 'workload:edge-gateway',
        severity: 'CRITICAL',
      }),
      DUMMY_CONTEXT,
    );
    expect(second).toMatchObject({
      incidentId: 'inc-seq-1',
      created: false,
      recoveryTriggered: false,
      disposition: 'ATTACHED',
    });
    expect(incidents[0]?.assetRefs).toEqual([
      'workload:edge-worker',
      'workload:edge-gateway',
    ]);
    expect(incidents[0]?.severity).toBe('CRITICAL');

    const unresolved = await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-3',
        fingerprint: 'fp-ghost',
        assetRef: null,
        linkStatus: 'UNRESOLVED',
        labels: { alertname: 'HostCpuHigh', host_name: 'ghost-node-99' },
      }),
      DUMMY_CONTEXT,
    );
    expect(unresolved.created).toBe(true);
    expect(incidents).toHaveLength(2);
    expect(incidents[1]?.assetRefs).toEqual([]);
  });

  it('groups out-of-order alerts when workload fails first and host node fails second', async () => {
    const { useCase, incidents } = createHarness();

    const first = await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-w1',
        fingerprint: 'fp-w1',
        assetRef: 'workload:edge-worker',
      }),
      DUMMY_CONTEXT,
    );
    const second = await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-n1',
        fingerprint: 'fp-n1',
        assetRef: 'asset:node-1',
      }),
      DUMMY_CONTEXT,
    );

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.incidentId).toBe(first.incidentId);
    expect(incidents).toHaveLength(1);
    expect(incidents[0]?.assetRefs).toEqual([
      'workload:edge-worker',
      'asset:node-1',
    ]);
  });

  it('bridges sibling nodes into 1 Incident when their shared rack also alerts', async () => {
    const { useCase, incidents } = createHarness();

    const n1 = await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-n1',
        fingerprint: 'fp-n1',
        assetRef: 'asset:node-1',
      }),
      DUMMY_CONTEXT,
    );
    const rack = await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-rack',
        fingerprint: 'fp-rack',
        assetRef: 'rack:rack-a1',
      }),
      DUMMY_CONTEXT,
    );
    const n2 = await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-n2',
        fingerprint: 'fp-n2',
        assetRef: 'asset:node-2',
      }),
      DUMMY_CONTEXT,
    );

    expect(n1.created).toBe(true);
    expect(rack.incidentId).toBe(n1.incidentId);
    expect(n2.incidentId).toBe(n1.incidentId);
    expect(incidents).toHaveLength(1);
    expect(incidents[0]?.assetRefs).toEqual([
      'asset:node-1',
      'rack:rack-a1',
      'asset:node-2',
    ]);
  });

  it('keeps OPEN Incident OPEN on partial resolve and transitions to VERIFYING only when all 2 alerts resolve', async () => {
    const { useCase, incidents, publishSpy } = createHarness();

    await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-1',
        fingerprint: 'fp-1',
        assetRef: 'workload:edge-worker',
      }),
      DUMMY_CONTEXT,
    );
    await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-2',
        fingerprint: 'fp-2',
        assetRef: 'workload:edge-gateway',
      }),
      DUMMY_CONTEXT,
    );
    incidents[0] = { ...incidents[0], status: 'OPEN' };

    const partial = await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-1',
        fingerprint: 'fp-1',
        assetRef: 'workload:edge-worker',
        status: 'resolved',
        endsAt: new Date('2026-12-12T10:17:00.000Z'),
      }),
      DUMMY_CONTEXT,
    );
    expect(partial.recoveryTriggered).toBe(false);
    expect(partial.pendingEvents).toEqual([]);
    expect(incidents[0]?.status).toBe('OPEN');
    expect(incidents[0]?.recoveryObserved).toBe(false);

    const resolved = await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-2',
        fingerprint: 'fp-2',
        assetRef: 'workload:edge-gateway',
        status: 'resolved',
        endsAt: new Date('2026-12-12T10:18:00.000Z'),
      }),
      DUMMY_CONTEXT,
    );

    expect(resolved.recoveryTriggered).toBe(true);
    expect(incidents[0]?.status).toBe('VERIFYING');
    expect(incidents[0]?.recoveryObserved).toBe(true);
    expect(publishSpy).not.toHaveBeenCalled();
    useCase.publishCommittedEvents(resolved.pendingEvents ?? []);
    expect(publishSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'incident.recovery_observed' }),
    );
    expect(publishSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'incident.status_changed' }),
    );
  });

  it('ignores orphan resolved alerts without creating an Incident', async () => {
    const { useCase, incidents, saveIncidentMock, publishSpy } =
      createHarness();

    const result = await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-orphan',
        fingerprint: 'fp-unseen-resolved',
        status: 'resolved',
        endsAt: NOW,
      }),
      DUMMY_CONTEXT,
    );

    expect(result).toEqual({
      incidentId: null,
      created: false,
      recoveryTriggered: false,
      disposition: 'IGNORED_ORPHAN_RESOLVED',
      pendingEvents: [],
    });
    expect(incidents).toHaveLength(0);
    expect(saveIncidentMock).not.toHaveBeenCalled();
    expect(publishSpy).not.toHaveBeenCalled();
  });

  it('does not over-group sibling nodes in the same rack/PDU when parent has no alert', async () => {
    const { useCase, incidents } = createHarness();

    const r1 = await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-n1',
        fingerprint: 'fp-n1',
        assetRef: 'asset:node-1',
      }),
      DUMMY_CONTEXT,
    );
    const r2 = await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-n2',
        fingerprint: 'fp-n2',
        assetRef: 'asset:node-2',
      }),
      DUMMY_CONTEXT,
    );

    expect(r1.created).toBe(true);
    expect(r2.created).toBe(true);
    expect(r1.incidentId).not.toBe(r2.incidentId);
    expect(incidents).toHaveLength(2);
  });

  it('acquires partitioned correlation lock before reading and defers SSE publish until publishCommittedEvents', async () => {
    const { useCase, store, acquireCorrelationLockMock, publishSpy } =
      createHarness();
    const callOrder: string[] = [];
    acquireCorrelationLockMock.mockImplementation((scopeKey: string) => {
      callOrder.push(`lock:${scopeKey}`);
      return Promise.resolve();
    });
    store.findByAlertFingerprint.mockImplementation(() => {
      callOrder.push('findByAlertFingerprint');
      return Promise.resolve(null);
    });
    store.findActiveWithinWindow.mockImplementation(() => {
      callOrder.push('findActiveWithinWindow');
      return Promise.resolve([]);
    });

    const result = await useCase.correlateAlert(
      makeAlert({ correlationScopeKey: 'scope:rack:rack-a1' }),
      DUMMY_CONTEXT,
    );
    expect(callOrder).toEqual([
      'lock:scope:rack:rack-a1',
      'findByAlertFingerprint',
      'findActiveWithinWindow',
    ]);
    // Must NOT publish inside correlateAlert (before tx commit)
    expect(publishSpy).not.toHaveBeenCalled();
    expect(result.pendingEvents).toHaveLength(1);

    useCase.publishCommittedEvents(result.pendingEvents ?? []);
    expect(publishSpy).toHaveBeenCalledTimes(1);
  });

  it('blocks DatasourceNoData synthetic resolve on heartbeat-absent alert while allowing real Grafana and multi-alert recovery', async () => {
    const { useCase, incidents } = createHarness();

    await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-hb-1',
        fingerprint: 'fp-hb-1',
        ruleUid: 'arimms_node_heartbeat_absent',
        signalClass: 'availability',
        assetRef: 'asset:node-1',
        labels: {
          node_id: 'node-1',
          alertname: 'Node Telemetry Heartbeat Absent',
        },
      }),
      DUMMY_CONTEXT,
    );
    await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-cpu-1',
        fingerprint: 'fp-cpu-1',
        ruleUid: 'arimms_node_cpu_high',
        signalClass: 'metric',
        assetRef: 'asset:node-1',
        labels: { node_id: 'node-1', alertname: 'High CPU' },
      }),
      DUMMY_CONTEXT,
    );
    incidents[0] = { ...incidents[0], status: 'OPEN' };

    const syntheticResolve = await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-hb-1',
        fingerprint: 'fp-hb-1',
        ruleUid: 'arimms_node_heartbeat_absent',
        signalClass: 'availability',
        assetRef: 'asset:node-1',
        status: 'resolved',
        endsAt: NOW,
        labels: { node_id: 'node-1', alertname: 'DatasourceNoData' },
      }),
      DUMMY_CONTEXT,
    );
    expect(syntheticResolve.recoveryTriggered).toBe(false);
    expect(incidents[0]?.status).toBe('OPEN');

    const cpuResolveWhileNoData = await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-cpu-1',
        fingerprint: 'fp-cpu-1',
        ruleUid: 'arimms_node_cpu_high',
        signalClass: 'metric',
        assetRef: 'asset:node-1',
        status: 'resolved',
        endsAt: NOW,
        labels: { node_id: 'node-1', alertname: 'High CPU' },
      }),
      DUMMY_CONTEXT,
    );
    expect(cpuResolveWhileNoData.recoveryTriggered).toBe(false);
    expect(incidents[0]?.status).toBe('OPEN');

    // Genuine Grafana resolve (no custom heartbeat_restored label required).
    const realRestored = await useCase.correlateAlert(
      makeAlert({
        alertId: 'alt-hb-1',
        fingerprint: 'fp-hb-1',
        ruleUid: 'arimms_node_heartbeat_absent',
        signalClass: 'availability',
        assetRef: 'asset:node-1',
        status: 'resolved',
        endsAt: NOW,
        labels: {
          node_id: 'node-1',
          alertname: 'Node Telemetry Heartbeat Absent',
        },
      }),
      DUMMY_CONTEXT,
    );
    expect(realRestored.recoveryTriggered).toBe(true);
    expect(incidents[0]?.status).toBe('VERIFYING');
    expect(incidents[0]?.recoveryObserved).toBe(true);
  });

  it('resolves asset:<uuid> to human name in title while preserving rootAssetRef', async () => {
    const { store, outbox, incidents } = createHarness();
    const uid = '3766e707-1235-42f1-ac15-0903ab9654b6';
    const assetGraph: jest.Mocked<AssetGraphQueriesPort> = {
      getSnapshot: jest.fn(),
      computeBlastRadius: jest.fn(),
      resolveAndComputeBlastRadius: jest.fn(),
      resolveTelemetryTarget: jest.fn(),
      computeUndirectedDistance: jest.fn(),
      computeCausalDistance: jest.fn().mockResolvedValue(null),
      resolveLocationScope: jest.fn().mockResolvedValue({
        site_id: 'site-1',
        room_id: 'room-1',
      }),
    };
    const batchQueries = {
      getAssets: jest.fn().mockResolvedValue([
        {
          id: uid,
          name: 'LENOVO CHENIEE 01',
          asset_type: 'NODE',
          lifecycle_state: 'ACTIVE',
          agent_id: null,
          current_placement: null,
        },
      ]),
    };
    const adjudicator: PairwiseAdjudicatorPort = {
      adjudicate: jest.fn(),
    };
    const eventBus = new IncidentEventBusService(store);
    const useCase = new CorrelateAlertUseCase(
      store,
      assetGraph,
      adjudicator,
      outbox,
      eventBus,
      undefined,
      () => NOW,
      () => 'id-human-1',
      batchQueries,
    );

    const res = await useCase.correlateAlert(
      makeAlert({
        assetRef: `asset:${uid}`,
        labels: { alertname: 'Host CPU Utilization High' },
      }),
      DUMMY_CONTEXT,
    );
    expect(res.created).toBe(true);
    expect(incidents[0]?.title).toBe(
      'Host CPU Utilization High on LENOVO CHENIEE 01',
    );
    expect(incidents[0]?.rootAssetRef).toBe(`asset:${uid}`);
  });
});

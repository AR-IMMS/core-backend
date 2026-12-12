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

  const store: jest.Mocked<IncidentStorePort> = {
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
    saveIncident: jest.fn<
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
    }),
    saveTicketDraft: jest.fn(),
    findTicketDraft: jest.fn(),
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
    getSnapshot: jest.fn(),
    computeBlastRadius: jest.fn(),
    resolveTelemetryTarget: jest.fn(),
    computeUndirectedDistance: jest.fn<
      Promise<number | null>,
      [AssetRef, AssetRef, number?]
    >((refA, refB) => {
      if (refA === refB) return Promise.resolve(0);
      const pair = [refA, refB].sort().join('<->');
      if (pair === 'workload:edge-gateway<->workload:edge-worker') {
        return Promise.resolve(1);
      }
      if (pair === 'asset:pdu-rack-a1<->workload:edge-worker') {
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

  return { useCase, incidents, store, outbox, publishSpy };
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
    expect(first).toEqual({
      incidentId: 'inc-seq-1',
      created: true,
      recoveryTriggered: false,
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
    expect(second).toEqual({
      incidentId: 'inc-seq-1',
      created: false,
      recoveryTriggered: false,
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

  it('transitions OPEN Incident to VERIFYING when all linked alerts resolve', async () => {
    const { useCase, incidents, publishSpy } = createHarness();

    await useCase.correlateAlert(makeAlert(), DUMMY_CONTEXT);
    incidents[0] = { ...incidents[0], status: 'OPEN' };

    const resolved = await useCase.correlateAlert(
      makeAlert({
        status: 'resolved',
        endsAt: new Date('2026-12-12T10:18:00.000Z'),
      }),
      DUMMY_CONTEXT,
    );

    expect(resolved.recoveryTriggered).toBe(true);
    expect(incidents[0]?.status).toBe('VERIFYING');
    expect(incidents[0]?.recoveryObserved).toBe(true);
    expect(publishSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'incident.recovery_observed' }),
    );
  });
});

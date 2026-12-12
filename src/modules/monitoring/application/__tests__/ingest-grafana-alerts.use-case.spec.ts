import type {
  AssetGraphQueriesPort,
  TelemetryTargetHint,
} from '@modules/asset-topology';
import type {
  CorrelatableAlertInput,
  CorrelateAlertResult,
  IncidentAlertCorrelatorPort,
} from '@modules/incidents';
import type {
  OutboxWriterPort,
  UnitOfWorkContext,
  UnitOfWorkPort,
} from '@platform/events';
import type {
  MonitoringAlertStorePort,
  UpsertAlertInput,
  UpsertAlertResult,
  WebhookIdempotencyRecord,
} from '../monitoring-alert-store.port';
import {
  IngestGrafanaAlertsUseCase,
  WebhookIdempotencyConflictError,
} from '../ingest-grafana-alerts.use-case';

const NOW = new Date('2026-12-12T10:15:00.000Z');
const DUMMY_CONTEXT = {} as UnitOfWorkContext;

function createHarness() {
  const upsertAlertMock = jest.fn<
    Promise<UpsertAlertResult>,
    [UpsertAlertInput, UnitOfWorkContext]
  >((input: UpsertAlertInput) =>
    Promise.resolve({
      deduplicated: false,
      alert: {
        alertId: input.alertId,
        fingerprint: input.fingerprint,
        ruleUid: input.ruleUid,
        signalClass: input.signalClass,
        assetRef: input.assetRef,
        linkStatus: input.linkStatus,
        incidentId: input.incidentId,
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

  const store: jest.Mocked<MonitoringAlertStorePort> = {
    upsertAlert: upsertAlertMock,
    attachIncidentId: jest.fn().mockResolvedValue(undefined),
    listAlerts: jest.fn(),
    findWebhookIdempotency: findWebhookIdempotencyMock,
    saveWebhookIdempotency: saveWebhookIdempotencyMock,
  };

  const assetGraph: jest.Mocked<AssetGraphQueriesPort> = {
    getSnapshot: jest.fn(),
    computeBlastRadius: jest.fn(),
    computeUndirectedDistance: jest.fn(),
    resolveLocationScope: jest.fn(),
    resolveTelemetryTarget: jest.fn((hint: TelemetryTargetHint) => {
      if (hint.service_name === 'edge-worker') {
        return Promise.resolve({
          link_status: 'LINKED',
          asset_ref: 'workload:edge-worker',
          graph_version: 'agv1_test',
          match_reason: 'workload_service',
        });
      }
      return Promise.resolve({
        link_status: 'UNRESOLVED',
        asset_ref: null,
        graph_version: 'agv1_test',
        match_reason: null,
      });
    }),
  };

  const correlator: jest.Mocked<IncidentAlertCorrelatorPort> = {
    correlateAlert: jest.fn<
      Promise<CorrelateAlertResult>,
      [CorrelatableAlertInput, UnitOfWorkContext]
    >((alert) =>
      Promise.resolve({
        incidentId:
          alert.linkStatus === 'LINKED' ? 'inc-linked-1' : 'inc-unresolved-1',
        created: true,
        recoveryTriggered: false,
      }),
    ),
  };

  const unitOfWork: UnitOfWorkPort = {
    run: jest.fn((op) => op(DUMMY_CONTEXT)),
  };
  const appendMock = jest.fn().mockResolvedValue(undefined);
  const outbox: jest.Mocked<OutboxWriterPort> = {
    append: appendMock,
  };
  let seq = 0;
  const useCase = new IngestGrafanaAlertsUseCase(
    store,
    assetGraph,
    correlator,
    unitOfWork,
    outbox,
    () => NOW,
    () => `id-${++seq}`,
  );
  return {
    useCase,
    upsertAlertMock,
    findWebhookIdempotencyMock,
    saveWebhookIdempotencyMock,
    appendMock,
  };
}

describe('IngestGrafanaAlertsUseCase', () => {
  it('links known targets, marks unknown targets UNRESOLVED, and clears zero endsAt', async () => {
    const { useCase, upsertAlertMock, appendMock } = createHarness();

    const result = await useCase.execute({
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
    });

    expect(result).toEqual({
      received: 2,
      deduplicated: 0,
      linked: 1,
      unresolved: 1,
      affected_incident_ids: ['inc-linked-1', 'inc-unresolved-1'],
    });
    expect(upsertAlertMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        assetRef: 'workload:edge-worker',
        linkStatus: 'LINKED',
        endsAt: null,
        severity: 'HIGH',
      }),
      DUMMY_CONTEXT,
    );
    expect(upsertAlertMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        assetRef: null,
        linkStatus: 'UNRESOLVED',
        severity: 'CRITICAL',
      }),
      DUMMY_CONTEXT,
    );
    expect(appendMock).toHaveBeenCalledTimes(1);
  });

  it('reuses cached Idempotency-Key result and rejects conflicting payloads', async () => {
    const {
      useCase,
      upsertAlertMock,
      findWebhookIdempotencyMock,
      saveWebhookIdempotencyMock,
    } = createHarness();

    const cachedResult = {
      received: 1,
      deduplicated: 0,
      linked: 1,
      unresolved: 0,
      affected_incident_ids: [],
    };
    const payload = {
      status: 'firing' as const,
      alerts: [
        {
          status: 'firing' as const,
          fingerprint: 'fp-1',
          startsAt: '2026-12-12T10:10:00Z',
          labels: { service_name: 'edge-worker' },
        },
      ],
      idempotencyKey: 'idem-abc',
    };

    await useCase.execute(payload);
    const savedCall = saveWebhookIdempotencyMock.mock.calls[0]?.[0];
    expect(savedCall).toBeDefined();

    findWebhookIdempotencyMock.mockResolvedValueOnce({
      key: 'idem-abc',
      payloadHash: savedCall.payloadHash,
      result: cachedResult,
    });

    const replay = await useCase.execute(payload);
    expect(replay).toEqual(cachedResult);
    expect(upsertAlertMock).toHaveBeenCalledTimes(1);

    findWebhookIdempotencyMock.mockResolvedValueOnce({
      key: 'idem-abc',
      payloadHash: 'different-hash',
      result: cachedResult,
    });
    await expect(useCase.execute(payload)).rejects.toBeInstanceOf(
      WebhookIdempotencyConflictError,
    );
  });
});

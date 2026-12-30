/* eslint-disable @typescript-eslint/unbound-method */
import type {
  AssetGraphQueriesPort,
  TelemetryTargetHint,
  TelemetryTargetResolution,
} from '@modules/asset-topology';
import type {
  IncidentAlertCorrelatorPort,
  IncidentCommittedEvent,
} from '@modules/incidents';
import type {
  OutboxWriterPort,
  UnitOfWorkContext,
  UnitOfWorkPort,
} from '@platform/events';
import type {
  EvaluateSuppressionInput,
  EvaluateSuppressionResult,
} from '../../contracts';
import type { NormalizedAlertRecord } from '../../domain/normalized-alert';
import type {
  MonitoringAlertStorePort,
  UpdateAlertSuppressionInput,
} from '../monitoring-alert-store.port';
import { ReconcileClosedWindowUseCase } from '../reconcile-closed-window.use-case';

const NOW = new Date('2026-12-27T11:00:00.000Z');
const DUMMY_CONTEXT = {} as UnitOfWorkContext;

function makeAlert(
  overrides: Partial<NormalizedAlertRecord>,
): NormalizedAlertRecord {
  return {
    alertId: 'alt-1',
    source: 'grafana',
    fingerprint: 'fp-1',
    ruleUid: 'rule-cpu-high',
    signalClass: 'metric',
    assetRef: 'asset:node-1',
    linkStatus: 'LINKED',
    suppressed: true,
    suppressionReason: 'SCHEDULED_MAINTENANCE_WINDOW',
    incidentId: null,
    suppressionState: 'SCHEDULED_WINDOW',
    suppressedByWindowId: 'win-1',
    siteId: 'site-1',
    roomId: 'room-1',
    rackId: 'rack-a1',
    severity: 'HIGH',
    status: 'firing',
    startsAt: new Date('2026-12-27T10:10:00.000Z'),
    endsAt: null,
    lastSeenAt: new Date('2026-12-27T10:55:00.000Z'),
    occurrenceCount: 3,
    labels: { node_id: 'node-1' },
    auditSequence: 1,
    ...overrides,
  };
}

describe('ReconcileClosedWindowUseCase', () => {
  function createHarness() {
    const store: jest.Mocked<MonitoringAlertStorePort> = {
      upsertAlert: jest.fn(),
      resolveSuppressedAlert: jest.fn().mockResolvedValue(null),
      attachIncidentId: jest.fn().mockResolvedValue(undefined),
      listFiringAlertsByWindow: jest.fn().mockResolvedValue([]),
      updateAlertSuppression: jest
        .fn<
          Promise<NormalizedAlertRecord>,
          [UpdateAlertSuppressionInput, UnitOfWorkContext]
        >()
        .mockImplementation((input) =>
          Promise.resolve(
            makeAlert({
              alertId: input.alertId,
              suppressionState: input.suppressionState,
              suppressedByWindowId: input.suppressedByWindowId,
            }),
          ),
        ),
      listAlerts: jest.fn(),
      findWebhookIdempotency: jest.fn(),
      saveWebhookIdempotency: jest.fn(),
    };

    const assetGraph: jest.Mocked<AssetGraphQueriesPort> = {
      getSnapshot: jest.fn(),
      computeBlastRadius: jest.fn(),
      resolveAndComputeBlastRadius: jest.fn(),
      computeUndirectedDistance: jest.fn(),
      computeCausalDistance: jest.fn(),
      resolveLocationScope: jest.fn(),
      resolveTelemetryTarget: jest
        .fn<Promise<TelemetryTargetResolution>, [TelemetryTargetHint]>()
        .mockResolvedValue({
          link_status: 'LINKED',
          asset_ref: 'asset:node-1',
          graph_version: 'agv1_1',
          match_reason: 'explicit_asset_ref',
          target_lifecycle_state: 'ACTIVE',
          correlation_scope_key: 'scope:rack:rack-a1',
          location_scope: {
            site_id: 'site-1',
            room_id: 'room-1',
            rack_id: 'rack-a1',
          },
        }),
    };

    const committedEvent: IncidentCommittedEvent = {
      seq: 1,
      eventId: 'evt-1',
      type: 'incident.candidate_created',
      incidentId: 'inc-reconciled-1',
      occurredAt: NOW,
      payload: { status: 'CANDIDATE' },
    };

    const correlator: jest.Mocked<IncidentAlertCorrelatorPort> = {
      correlateAlert: jest.fn().mockResolvedValue({
        incidentId: 'inc-reconciled-1',
        created: true,
        recoveryTriggered: false,
        disposition: 'CREATED',
        pendingEvents: [committedEvent],
      }),
      publishCommittedEvents: jest.fn(),
    };

    const unitOfWorkRunMock = jest.fn(
      (work: (ctx: UnitOfWorkContext) => unknown) =>
        Promise.resolve(work(DUMMY_CONTEXT)),
    );
    const unitOfWork: UnitOfWorkPort = {
      run: unitOfWorkRunMock as UnitOfWorkPort['run'],
    };

    const outbox: jest.Mocked<OutboxWriterPort> = {
      append: jest.fn().mockResolvedValue(undefined),
    };

    return {
      store,
      assetGraph,
      correlator,
      unitOfWork,
      unitOfWorkRunMock,
      outbox,
      committedEvent,
    };
  }

  it('returns zero counts immediately when no firing alerts were suppressed by the window', async () => {
    const h = createHarness();
    const useCase = new ReconcileClosedWindowUseCase(
      h.store,
      h.assetGraph,
      h.correlator,
      h.unitOfWork,
      h.outbox,
      () => 'id-1',
    );

    const result = await useCase.reconcileClosedWindow({
      windowId: 'win-empty',
      reconciledAtUtc: NOW,
    });

    expect(result).toEqual({
      schema_version: '1.0',
      window_id: 'win-empty',
      reconciled_at_utc: NOW.toISOString(),
      evaluated_count: 0,
      correlated_count: 0,
      reanchored_window_count: 0,
      retained_asset_maintenance_count: 0,
      affected_incident_ids: [],
    });
    expect(h.unitOfWorkRunMock).not.toHaveBeenCalled();
  });

  it('handles re-anchor, ASSET_MAINTENANCE retention, and immediate Incident correlation + post-commit SSE', async () => {
    const h = createHarness();
    const alertPromote = makeAlert({
      alertId: 'alt-promote',
      assetRef: 'asset:node-1',
    });
    const alertReanchor = makeAlert({
      alertId: 'alt-reanchor',
      assetRef: 'asset:node-2',
    });
    const alertMaint = makeAlert({
      alertId: 'alt-maint',
      assetRef: 'asset:node-3',
    });

    h.store.listFiringAlertsByWindow.mockResolvedValue([
      alertPromote,
      alertReanchor,
      alertMaint,
    ]);

    h.assetGraph.resolveTelemetryTarget.mockImplementation((hint) => {
      if (hint.asset_ref === 'asset:node-3') {
        return Promise.resolve({
          link_status: 'LINKED',
          asset_ref: 'asset:node-3',
          graph_version: 'agv1_1',
          match_reason: 'explicit_asset_ref',
          target_lifecycle_state: 'MAINTENANCE',
          correlation_scope_key: 'scope:asset:node-3',
        });
      }
      const ref = (hint.asset_ref ?? 'asset:node-1') as `asset:${string}`;
      return Promise.resolve({
        link_status: 'LINKED',
        asset_ref: ref,
        graph_version: 'agv1_1',
        match_reason: 'explicit_asset_ref',
        target_lifecycle_state: 'ACTIVE',
        correlation_scope_key: `scope:${ref}`,
        location_scope: {
          site_id: 'site-1',
          room_id: 'room-1',
          rack_id: 'rack-a1',
        },
      });
    });

    const windowEvaluator = {
      evaluateSuppression: jest
        .fn<Promise<EvaluateSuppressionResult>, [EvaluateSuppressionInput]>()
        .mockImplementation((input) => {
          if (input.assetRef === 'asset:node-2') {
            return Promise.resolve({
              decision: 'SUPPRESSED',
              windowId: 'win-other-2',
            });
          }
          return Promise.resolve({ decision: 'ALLOW', windowId: null });
        }),
    };

    const useCase = new ReconcileClosedWindowUseCase(
      h.store,
      h.assetGraph,
      h.correlator,
      h.unitOfWork,
      h.outbox,
      () => 'id-1',
      windowEvaluator,
    );

    const result = await useCase.reconcileClosedWindow({
      windowId: 'win-1',
      reconciledAtUtc: NOW,
      requestContext: { request_id: 'req-1' },
    });

    expect(result).toEqual({
      schema_version: '1.0',
      window_id: 'win-1',
      reconciled_at_utc: NOW.toISOString(),
      evaluated_count: 3,
      correlated_count: 1,
      reanchored_window_count: 1,
      retained_asset_maintenance_count: 1,
      affected_incident_ids: ['inc-reconciled-1'],
    });

    expect(h.store.updateAlertSuppression).toHaveBeenCalledWith(
      {
        alertId: 'alt-promote',
        suppressionState: 'NONE',
        suppressedByWindowId: null,
      },
      DUMMY_CONTEXT,
    );
    expect(h.store.updateAlertSuppression).toHaveBeenCalledWith(
      {
        alertId: 'alt-reanchor',
        suppressionState: 'SCHEDULED_WINDOW',
        suppressedByWindowId: 'win-other-2',
      },
      DUMMY_CONTEXT,
    );
    expect(h.store.updateAlertSuppression).toHaveBeenCalledWith(
      {
        alertId: 'alt-maint',
        suppressionState: 'ASSET_MAINTENANCE',
        suppressedByWindowId: null,
      },
      DUMMY_CONTEXT,
    );
    expect(h.store.attachIncidentId).toHaveBeenCalledWith(
      'alt-promote',
      'inc-reconciled-1',
      DUMMY_CONTEXT,
    );
    expect(h.outbox.append).toHaveBeenCalledWith(
      expect.objectContaining({
        producer: 'monitoring',
        payload: expect.objectContaining({
          action: 'monitoring.window.reconciled',
        }) as unknown,
      }),
      DUMMY_CONTEXT,
    );
    expect(h.correlator.publishCommittedEvents).toHaveBeenCalledWith([
      h.committedEvent,
    ]);
  });
});

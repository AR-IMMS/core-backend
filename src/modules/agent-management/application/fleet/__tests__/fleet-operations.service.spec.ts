import {
  FLEET_AUDIT_ACTIONS,
  FLEET_AUDIT_AGENT_ID_FIELD,
} from '../../../contracts';
import type { FleetOperationsPort } from '../../ports/fleet/fleet-operations.port';
import type { FleetActorContext } from '../../ports/fleet/fleet.types';
import { FleetAuditEmitter } from '../fleet-audit-emitter';
import { FleetOperationsService } from '../fleet-operations.service';

describe('FleetOperationsService', () => {
  const actor: FleetActorContext = {
    actorId: 'admin-1',
    actorRole: 'IT_ADMIN',
    requestId: 'req-123',
  };

  function setup() {
    const captureSnapshot = jest.fn();
    const previewProcessor = jest.fn();
    const getAgentDiagnostics = jest.fn();
    const restartCollector = jest.fn();
    const getRestartOperation = jest.fn();
    const port: FleetOperationsPort = {
      captureSnapshot,
      previewProcessor,
      getAgentDiagnostics,
      restartCollector,
      getRestartOperation,
    };
    const emit = jest.fn().mockResolvedValue(undefined);
    const audit = { emit } as unknown as FleetAuditEmitter;
    const service = new FleetOperationsService(port, audit);
    return {
      captureSnapshot,
      previewProcessor,
      getAgentDiagnostics,
      restartCollector,
      getRestartOperation,
      emit,
      service,
    };
  }

  test('captureSnapshot delegates to port and emits SNAPSHOT_CAPTURED audit', async () => {
    const { captureSnapshot, emit, service } = setup();
    const expected = {
      snapshot_id: 'snap-1',
      signal: 'traces',
      items: [{ id: 1 }, { id: 2 }],
      truncated: false,
      captured_at: '2026-12-23T00:00:00.000Z',
    };
    captureSnapshot.mockResolvedValue(expected);

    const res = await service.captureSnapshot(
      { agentId: 'agent-1', pipeline: 'traces', maxItems: 10 },
      actor,
    );

    expect(res).toBe(expected);
    expect(captureSnapshot).toHaveBeenCalledWith(
      { agentId: 'agent-1', pipeline: 'traces', maxItems: 10 },
      actor,
    );
    expect(emit).toHaveBeenCalledWith({
      actor,
      action: FLEET_AUDIT_ACTIONS.SNAPSHOT_CAPTURED,
      resourceType: 'fleet.snapshot',
      resourceId: 'snap-1',
      changes: [
        { field: FLEET_AUDIT_AGENT_ID_FIELD, after: 'agent-1' },
        { field: 'snapshot_id', after: 'snap-1' },
        { field: 'item_count', after: 2 },
        { field: 'truncated', after: false },
      ],
    });
  });

  test('previewProcessor delegates to port and emits PREVIEW_EXECUTED audit', async () => {
    const { previewProcessor, emit, service } = setup();
    const expected = {
      before: [{ a: 1 }],
      after: [{ a: 2 }],
      warnings: ['warn-1'],
    };
    previewProcessor.mockResolvedValue(expected);

    const res = await service.previewProcessor(
      {
        signal: 'traces',
        snapshotItems: [{ a: 1 }],
        draftProcessorYaml: 'attributes:\n',
      },
      actor,
    );

    expect(res).toBe(expected);
    expect(emit).toHaveBeenCalledWith({
      actor,
      action: FLEET_AUDIT_ACTIONS.PREVIEW_EXECUTED,
      resourceType: 'fleet.preview',
      resourceId: 'req-123',
      changes: [
        { field: 'before_count', after: 1 },
        { field: 'after_count', after: 1 },
        { field: 'warning_count', after: 1 },
      ],
    });
  });

  test('getAgentDiagnostics delegates to port without emitting audit', async () => {
    const { getAgentDiagnostics, emit, service } = setup();
    const expected = {
      agent_id: 'agent-1',
      overall_healthy: true,
      start_time_unix_nano: '100',
      components_health: [],
      error_logs: [],
      truncated: false,
      redacted: true,
      captured_at: '2026-12-23T00:00:00.000Z',
    };
    getAgentDiagnostics.mockResolvedValue(expected);

    const res = await service.getAgentDiagnostics(
      { agentId: 'agent-1', maxLogLines: 50 },
      actor,
    );

    expect(res).toBe(expected);
    expect(getAgentDiagnostics).toHaveBeenCalledWith(
      { agentId: 'agent-1', maxLogLines: 50 },
      actor,
    );
    expect(emit).not.toHaveBeenCalled();
  });

  test('restartCollector delegates to port and emits COLLECTOR_RESTART_REQUESTED audit', async () => {
    const { restartCollector, emit, service } = setup();
    const expected = {
      operation_id: 'op-1',
      agent_id: 'agent-1',
      status: 'PENDING' as const,
      previous_start_time_unix_nano: '100',
      new_start_time_unix_nano: '0',
      requested_at: '2026-12-23T00:00:00.000Z',
    };
    restartCollector.mockResolvedValue(expected);

    const res = await service.restartCollector(
      { agentId: 'agent-1', idempotencyKey: 'key-1' },
      actor,
    );

    expect(res).toBe(expected);
    expect(emit).toHaveBeenCalledWith({
      actor,
      action: FLEET_AUDIT_ACTIONS.COLLECTOR_RESTART_REQUESTED,
      resourceType: 'fleet.operation',
      resourceId: 'op-1',
      changes: [
        { field: FLEET_AUDIT_AGENT_ID_FIELD, after: 'agent-1' },
        { field: 'operation_id', after: 'op-1' },
        { field: 'status', after: 'PENDING' },
      ],
    });
  });

  test('getRestartOperation delegates operationId and actor without emitting audit', async () => {
    const { getRestartOperation, emit, service } = setup();
    const expected = {
      operation_id: 'op-1',
      agent_id: 'agent-1',
      status: 'VERIFIED_HEALTHY' as const,
      previous_start_time_unix_nano: '100',
      new_start_time_unix_nano: '200',
      requested_at: '2026-12-23T00:00:00.000Z',
      verified_at: '2026-12-23T00:00:05.000Z',
    };
    getRestartOperation.mockResolvedValue(expected);

    const res = await service.getRestartOperation('op-1', actor);

    expect(res).toBe(expected);
    expect(getRestartOperation).toHaveBeenCalledWith('op-1', actor);
    expect(emit).not.toHaveBeenCalled();
  });
});

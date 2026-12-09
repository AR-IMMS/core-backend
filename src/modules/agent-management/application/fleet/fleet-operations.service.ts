import {
  FLEET_AUDIT_ACTIONS,
  FLEET_AUDIT_AGENT_ID_FIELD,
} from '../../contracts';
import type {
  AgentDiagnosticsResult,
  CaptureSnapshotResult,
  FleetOperationsPort,
  PreviewProcessorResult,
  RestartOperationResult,
} from '../ports/fleet/fleet-operations.port';
import type { FleetActorContext } from '../ports/fleet/fleet.types';
import type { FleetAuditEmitter } from './fleet-audit-emitter';

export class FleetOperationsService {
  constructor(
    private readonly port: FleetOperationsPort,
    private readonly audit: FleetAuditEmitter,
  ) {}

  async captureSnapshot(
    input: {
      readonly agentId: string;
      readonly pipeline: string;
      readonly maxItems?: number;
      readonly timeoutMs?: number;
      readonly continuousStream?: boolean;
      readonly persistSamples?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<CaptureSnapshotResult> {
    const result = await this.port.captureSnapshot(input, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.SNAPSHOT_CAPTURED,
      resourceType: 'fleet.snapshot',
      resourceId: result.snapshot_id,
      changes: [
        { field: FLEET_AUDIT_AGENT_ID_FIELD, after: input.agentId },
        { field: 'snapshot_id', after: result.snapshot_id },
        { field: 'item_count', after: result.items.length },
        { field: 'truncated', after: result.truncated },
      ],
    });
    return result;
  }

  async previewProcessor(
    input: {
      readonly signal?: string;
      readonly snapshotItems: readonly unknown[];
      readonly draftProcessorYaml: string;
      readonly multiBatch?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<PreviewProcessorResult> {
    const result = await this.port.previewProcessor(input, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.PREVIEW_EXECUTED,
      resourceType: 'fleet.preview',
      resourceId: actor.requestId || 'preview',
      changes: [
        { field: 'before_count', after: result.before.length },
        { field: 'after_count', after: result.after.length },
        { field: 'warning_count', after: result.warnings.length },
      ],
    });
    return result;
  }

  getAgentDiagnostics(
    input: {
      readonly agentId: string;
      readonly maxLogLines?: number;
      readonly timeoutMs?: number;
      readonly followStream?: boolean;
      readonly includePprof?: boolean;
      readonly remoteShell?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<AgentDiagnosticsResult> {
    return this.port.getAgentDiagnostics(input, actor);
  }

  async restartCollector(
    input: {
      readonly agentId: string;
      readonly idempotencyKey: string;
      readonly hostReboot?: boolean;
      readonly upgradeBinary?: boolean;
      readonly targetVersion?: string;
    },
    actor: FleetActorContext,
  ): Promise<RestartOperationResult> {
    const result = await this.port.restartCollector(input, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.COLLECTOR_RESTART_REQUESTED,
      resourceType: 'fleet.operation',
      resourceId: result.operation_id,
      changes: [
        { field: FLEET_AUDIT_AGENT_ID_FIELD, after: result.agent_id },
        { field: 'operation_id', after: result.operation_id },
        { field: 'status', after: result.status },
      ],
    });
    return result;
  }

  getRestartOperation(
    operationId: string,
    actor: FleetActorContext,
  ): Promise<RestartOperationResult> {
    return this.port.getRestartOperation(operationId, actor);
  }
}

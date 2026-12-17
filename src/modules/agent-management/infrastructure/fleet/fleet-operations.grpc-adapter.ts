import type { OnModuleDestroy } from '@nestjs/common';
import {
  OperationsServiceClient,
  type CaptureSnapshotResponse,
  type GetAgentDiagnosticsResponse,
  type GetRestartOperationResponse,
  type PreviewProcessorResponse,
  type RestartCollectorResponse,
} from '@/generated-fleet/fleet/operations/v1/operations';
import type {
  AgentDiagnosticsResult,
  CaptureSnapshotResult,
  FleetOperationsPort,
  PreviewProcessorResult,
  RestartOperationResult,
} from '../../application/ports/fleet/fleet-operations.port';
import type { FleetActorContext } from '../../application/ports/fleet/fleet.types';
import { FleetGrpcClient } from './fleet-grpc-client';

export class FleetOperationsGrpcAdapter
  implements FleetOperationsPort, OnModuleDestroy
{
  private readonly stub: OperationsServiceClient | null;

  constructor(
    private readonly client: FleetGrpcClient,
    stub?: OperationsServiceClient,
  ) {
    this.stub =
      stub ??
      client.createServiceClient(
        (target, creds, opts) =>
          new OperationsServiceClient(target, creds, opts),
      );
  }

  onModuleDestroy(): void {
    this.stub?.close();
  }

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
    const res = await this.client.invokeGateway<
      OperationsServiceClient,
      CaptureSnapshotResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.captureSnapshot(
          {
            agentId: input.agentId,
            pipeline: input.pipeline,
            maxItems: input.maxItems ?? 20,
            timeoutMs: input.timeoutMs ?? 5000,
            continuousStream: input.continuousStream ?? false,
            persistSamples: input.persistSamples ?? false,
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: false, retryable: false },
    );
    return {
      snapshot_id: res.snapshotId,
      signal: res.signal,
      items: res.itemsJson.map(parseJsonItem),
      truncated: res.truncated,
      captured_at: res.capturedAt?.toISOString() ?? new Date(0).toISOString(),
    };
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
    const res = await this.client.invokeGateway<
      OperationsServiceClient,
      PreviewProcessorResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.previewProcessor(
          {
            signal: input.signal ?? 'traces',
            snapshotItemsJson: input.snapshotItems.map((item) =>
              typeof item === 'string' ? item : JSON.stringify(item),
            ),
            draftProcessorYaml: input.draftProcessorYaml,
            multiBatch: input.multiBatch ?? false,
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: false, retryable: false },
    );
    return {
      before: res.beforeJson.map(parseJsonItem),
      after: res.afterJson.map(parseJsonItem),
      warnings: [...res.warnings],
    };
  }

  async getAgentDiagnostics(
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
    const res = await this.client.invokeGateway<
      OperationsServiceClient,
      GetAgentDiagnosticsResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.getAgentDiagnostics(
          {
            agentId: input.agentId,
            maxLogLines: input.maxLogLines ?? 100,
            timeoutMs: input.timeoutMs ?? 5000,
            followStream: input.followStream ?? false,
            includePprof: input.includePprof ?? false,
            remoteShell: input.remoteShell ?? false,
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: true, retryable: false },
    );
    return {
      agent_id: res.agentId,
      overall_healthy: res.overallHealthy,
      start_time_unix_nano: res.startTimeUnixNano,
      components_health: res.componentsHealth.map((c) => ({
        component_id: c.componentId,
        kind: c.kind,
        pipeline: c.pipeline,
        status: c.status,
        healthy: c.healthy,
        ...(c.lastError ? { last_error: c.lastError } : {}),
        status_time_unix_nano: c.statusTimeUnixNano,
      })),
      error_logs: [...res.errorLogs],
      truncated: res.truncated,
      redacted: res.redacted,
      captured_at: res.capturedAt?.toISOString() ?? new Date(0).toISOString(),
    };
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
    const res = await this.client.invokeGateway<
      OperationsServiceClient,
      RestartCollectorResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.restartCollector(
          {
            agentId: input.agentId,
            idempotencyKey: input.idempotencyKey,
            hostReboot: input.hostReboot ?? false,
            upgradeBinary: input.upgradeBinary ?? false,
            targetVersion: input.targetVersion ?? '',
          },
          md,
          opts,
          cb,
        ),
      {
        actor: { ...actor, idempotencyKey: input.idempotencyKey },
        readOnly: false,
        retryable: false,
      },
    );
    return mapRestartResponse(res);
  }

  async getRestartOperation(
    operationId: string,
    actor: FleetActorContext,
  ): Promise<RestartOperationResult> {
    const res = await this.client.invokeGateway<
      OperationsServiceClient,
      GetRestartOperationResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.getRestartOperation({ operationId }, md, opts, cb),
      { actor, readOnly: true, retryable: true },
    );
    return mapRestartResponse(res);
  }
}

function mapRestartResponse(
  res: RestartCollectorResponse | GetRestartOperationResponse,
): RestartOperationResult {
  return {
    operation_id: res.operationId,
    agent_id: res.agentId,
    status: res.status,
    previous_start_time_unix_nano: res.previousStartTimeUnixNano,
    new_start_time_unix_nano: res.newStartTimeUnixNano,
    requested_at: res.requestedAt?.toISOString() ?? new Date(0).toISOString(),
    ...(res.verifiedAt ? { verified_at: res.verifiedAt.toISOString() } : {}),
    ...(res.lastError ? { last_error: res.lastError } : {}),
    ...(res.operationType === 'BINARY_UPGRADE' ||
    res.operationType === 'COLLECTOR_RESTART'
      ? { operation_type: res.operationType }
      : {}),
    ...(res.packageName ? { package_name: res.packageName } : {}),
    ...(res.previousVersion ? { previous_version: res.previousVersion } : {}),
    ...(res.targetVersion ? { target_version: res.targetVersion } : {}),
    ...(res.newVersion ? { new_version: res.newVersion } : {}),
    ...(res.packageStatus ? { package_status: res.packageStatus } : {}),
    ...(res.rolledBack !== undefined ? { rolled_back: res.rolledBack } : {}),
  };
}

function parseJsonItem(raw: string): unknown {
  if (!raw || !raw.trim()) return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

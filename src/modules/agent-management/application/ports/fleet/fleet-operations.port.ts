import type { FleetActorContext } from './fleet.types';

export interface CaptureSnapshotResult {
  readonly snapshot_id: string;
  readonly signal: string;
  readonly items: readonly unknown[];
  readonly truncated: boolean;
  readonly captured_at: string;
}

export interface PreviewProcessorResult {
  readonly before: readonly unknown[];
  readonly after: readonly unknown[];
  readonly warnings: readonly string[];
}

export interface ComponentHealthStatusView {
  readonly component_id: string;
  readonly kind: string;
  readonly pipeline: string;
  readonly status: string;
  readonly healthy: boolean;
  readonly last_error?: string;
  readonly status_time_unix_nano: string;
}

export interface AgentDiagnosticsResult {
  readonly agent_id: string;
  readonly overall_healthy: boolean;
  readonly start_time_unix_nano: string;
  readonly components_health: readonly ComponentHealthStatusView[];
  readonly error_logs: readonly string[];
  readonly truncated: boolean;
  readonly redacted: boolean;
  readonly captured_at: string;
}

export interface RestartOperationResult {
  readonly operation_id: string;
  readonly agent_id: string;
  readonly status: string;
  readonly previous_start_time_unix_nano: string;
  readonly new_start_time_unix_nano: string;
  readonly requested_at: string;
  readonly verified_at?: string;
  readonly last_error?: string;
  readonly operation_type?: 'COLLECTOR_RESTART' | 'BINARY_UPGRADE';
  readonly package_name?: string;
  readonly previous_version?: string;
  readonly target_version?: string;
  readonly new_version?: string;
  readonly package_status?: string;
  readonly rolled_back?: boolean;
}

export interface FleetOperationsPort {
  captureSnapshot(
    input: {
      readonly agentId: string;
      readonly pipeline: string;
      readonly maxItems?: number;
      readonly timeoutMs?: number;
      readonly continuousStream?: boolean;
      readonly persistSamples?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<CaptureSnapshotResult>;

  previewProcessor(
    input: {
      readonly signal?: string;
      readonly snapshotItems: readonly unknown[];
      readonly draftProcessorYaml: string;
      readonly multiBatch?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<PreviewProcessorResult>;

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
  ): Promise<AgentDiagnosticsResult>;

  restartCollector(
    input: {
      readonly agentId: string;
      readonly idempotencyKey: string;
      readonly hostReboot?: boolean;
      readonly upgradeBinary?: boolean;
      readonly targetVersion?: string;
    },
    actor: FleetActorContext,
  ): Promise<RestartOperationResult>;

  getRestartOperation(
    operationId: string,
    actor: FleetActorContext,
  ): Promise<RestartOperationResult>;
}

export const FLEET_OPERATIONS_PORT = Symbol('FLEET_OPERATIONS_PORT');

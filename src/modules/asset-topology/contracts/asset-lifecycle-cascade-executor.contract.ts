export const ASSET_LIFECYCLE_CASCADE_EXECUTOR_PORT = Symbol(
  'ASSET_LIFECYCLE_CASCADE_EXECUTOR_PORT',
);

export type CascadeAssetAction = 'UNMAP' | 'RETIRE' | 'PURGE';

export interface CascadeGateSnapshot {
  readonly nodeId: string;
  readonly operationId: string;
  readonly version: number;
  readonly previousState: 'OPEN' | 'CLOSED';
  readonly activeBinding: {
    readonly installationId: string;
    readonly bindingId: string;
  } | null;
}

export interface CascadeOperationSnapshot {
  readonly operationId: string;
  readonly nodeId: string;
  readonly action: CascadeAssetAction;
  readonly stage: string;
  readonly outcome?: 'COMMIT' | 'ABORT';
  readonly rejectionCode?: string;
  readonly completionGateState?: 'OPEN' | 'CLOSED';
  readonly unlinkFinalized?: boolean;
  readonly gate?: CascadeGateSnapshot;
}

export interface AssetLifecycleCascadeExecutorPort {
  loadOperation(operationId: string): Promise<CascadeOperationSnapshot | null>;
  recordGate(operationId: string, gate: CascadeGateSnapshot): Promise<void>;
  markUnlinkFinalized(operationId: string): Promise<void>;
  markReconcileHold(operationId: string, safeError: string): Promise<void>;
  markComplete(operationId: string): Promise<void>;
  recordPreUnlinkAbort(input: {
    readonly operationId: string;
    readonly nodeId: string;
    readonly actorId: string;
    readonly requestId?: string;
    readonly safeCode: string;
    readonly completionGateState: 'OPEN' | 'CLOSED';
  }): Promise<void>;
  applyAssetMutation(input: {
    readonly operationId: string;
    readonly nodeId: string;
    readonly action: CascadeAssetAction;
    readonly actorId: string;
    readonly requestId?: string;
  }): Promise<{
    readonly outcome: 'COMMIT' | 'ABORT';
    readonly completionGateState: 'OPEN' | 'CLOSED';
    readonly rejectionCode?: string;
  }>;
}

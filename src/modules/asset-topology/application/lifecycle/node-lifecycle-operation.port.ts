import type { UnitOfWorkContext } from '@platform/events';
import type { AssetActor } from '../assets/asset-registration.use-case';
import type { AgentNodeEnrollmentGate } from '@modules/agent-management/contracts';

import type { RequestAssetMaintenanceStateChange } from '../../contracts';

export type NodeLifecycleAction =
  | 'RETIRE'
  | 'UNRETIRE'
  | 'UNMAP'
  | 'PURGE'
  | 'ENTER_MAINTENANCE'
  | 'EXIT_MAINTENANCE';
export type GateCompletionState = 'OPEN' | 'CLOSED';
export interface MaintenanceIntent {
  readonly source: RequestAssetMaintenanceStateChange['source'];
  readonly actor: AssetActor;
}

export interface NodeLifecycleCascadeTarget {
  readonly bindingId: string;
  readonly invitationId: string;
  readonly installationId: string;
  readonly fleetBindingId: string;
}

export function isMaintenanceAction(action: NodeLifecycleAction): boolean {
  return action === 'ENTER_MAINTENANCE' || action === 'EXIT_MAINTENANCE';
}
export type NodeLifecycleStage =
  | 'GATE_CLOSE_PENDING'
  | 'PENDING_CASCADE'
  | 'RECONCILE_HOLD'
  | 'CORE_CHANGE_PENDING'
  | 'COMMIT_PENDING_GATE_FINALIZE'
  | 'ABORT_PENDING_GATE_RESTORE'
  | 'COMPLETE';
export type PendingNodeLifecycleStage = Exclude<NodeLifecycleStage, 'COMPLETE'>;
export type NodeLifecycleOutcome = 'COMMIT' | 'ABORT';

export interface NodeLifecycleOperation {
  readonly operationId: string;
  readonly nodeId: string;
  readonly action: NodeLifecycleAction;
  readonly actorId: string;
  readonly idempotencyHash: string | null;
  readonly fingerprint: string;
  readonly stage: NodeLifecycleStage;
  readonly gate?: AgentNodeEnrollmentGate;
  readonly cascadeTarget?: NodeLifecycleCascadeTarget;
  readonly unlinkFinalized?: boolean;
  readonly outcome?: NodeLifecycleOutcome;
  readonly maintenanceIntent?: MaintenanceIntent;
  readonly completionGateState?: GateCompletionState;
  readonly rejectionCode?: string;
  readonly safeError?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NodeLifecycleOperationPort {
  begin(input: {
    readonly operationId: string;
    readonly nodeId: string;
    readonly action: NodeLifecycleAction;
    readonly actor: AssetActor;
    readonly idempotencyHash: string | null;
    readonly fingerprint: string;
    readonly initialStage?: 'GATE_CLOSE_PENDING' | 'PENDING_CASCADE';
    readonly cascadeTarget?: NodeLifecycleCascadeTarget;
    readonly maintenanceIntent?: MaintenanceIntent;
    readonly now: Date;
  }): Promise<{
    readonly created: boolean;
    readonly operation: NodeLifecycleOperation;
  }>;
  findById(operationId: string): Promise<NodeLifecycleOperation | null>;
  findPending(input: {
    readonly nodeId?: string;
    readonly stage?: PendingNodeLifecycleStage;
    readonly limit: number;
    readonly after?: {
      readonly createdAt: Date;
      readonly operationId: string;
    };
  }): Promise<{
    readonly items: readonly NodeLifecycleOperation[];
    readonly hasMore: boolean;
  }>;
  recordGate(
    operationId: string,
    gate: AgentNodeEnrollmentGate,
    now: Date,
  ): Promise<void>;
  recordFailure(
    operationId: string,
    safeError: string,
    now: Date,
  ): Promise<void>;
  recordOutcome(
    input: {
      readonly operationId: string;
      readonly outcome: NodeLifecycleOutcome;
      readonly safeError?: string;
      readonly completionGateState?: GateCompletionState;
      readonly now: Date;
    },
    context: UnitOfWorkContext,
  ): Promise<void>;
  markComplete(operationId: string, now: Date): Promise<void>;
  markUnlinkFinalized?(
    operationId: string,
    now: Date,
    context?: UnitOfWorkContext,
  ): Promise<void>;
  markReconcileHold?(
    operationId: string,
    safeError: string,
    now: Date,
  ): Promise<void>;
}

export const NODE_LIFECYCLE_OPERATION_PORT = Symbol(
  'NODE_LIFECYCLE_OPERATION_PORT',
);

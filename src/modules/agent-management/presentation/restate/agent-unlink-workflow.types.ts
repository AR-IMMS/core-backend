import { createHash } from 'node:crypto';
import type * as restate from '@restatedev/restate-sdk';

export const AGENT_UNLINK_WORKFLOW_NAME = 'AgentUnlinkWorkflow';

/** Only a trusted, authorized caller may supply actor attribution. */
export interface AgentUnlinkWorkflowInput {
  readonly bindingId: string;
  readonly nodeId: string;
  readonly actorId: string;
  readonly requestId: string;
}

export type UnlinkStage =
  | 'PREPARING'
  | 'ACQUIRING_GATE'
  | 'VALIDATING_TARGET'
  | 'UNLINKING'
  | 'FINALIZING'
  | 'COMPLETING_GATE'
  | 'ABORTING'
  | 'COMPLETED'
  | 'REJECTED'
  | 'RECONCILIATION_REQUIRED';

/** Execution progress, never a business entity or a MongoDB document. */
export interface AgentUnlinkWorkflowStatus {
  readonly operationId: string;
  readonly bindingId: string;
  readonly nodeId: string;
  readonly stage: UnlinkStage;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly failureCode: string | null;
  readonly revokedAt?: string;
}

/** Stable identity for one immutable binding, independent of caller or retry. */
export function unlinkOperationId(bindingId: string): string {
  return createHash('sha256')
    .update(JSON.stringify(['agent-management.unlink.workflow.v1', bindingId]))
    .digest('hex');
}

/** Reject malformed inputs before using them for business reads or remote calls. */
export function validUnlinkInput(
  value: unknown,
): value is AgentUnlinkWorkflowInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const input = value as Record<string, unknown>;
  return (
    typeof input.bindingId === 'string' &&
    input.bindingId.startsWith('fleet:') &&
    input.bindingId.length > 'fleet:'.length &&
    ['bindingId', 'nodeId', 'actorId', 'requestId'].every((key) => {
      const field = input[key];
      return (
        typeof field === 'string' &&
        field.length > 0 &&
        field.length <= 512 &&
        field.trim() === field
      );
    })
  );
}

/** Native remote contract for trusted callers, without importing Nest providers. */
export type AgentUnlinkWorkflowContract = {
  run(
    ctx: restate.WorkflowContext,
    input: AgentUnlinkWorkflowInput,
  ): Promise<AgentUnlinkWorkflowStatus>;
  getStatus(
    ctx: restate.WorkflowSharedContext,
  ): Promise<AgentUnlinkWorkflowStatus | null>;
};

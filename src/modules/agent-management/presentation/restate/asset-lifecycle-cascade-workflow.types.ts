import type * as restate from '@restatedev/restate-sdk';
import type {
  CascadeBindingTarget,
  CascadeExecutionOutcome,
  CascadeLifecycleAction,
} from '../../contracts/agent-lifecycle-cascade.contract';

export const ASSET_LIFECYCLE_CASCADE_WORKFLOW_NAME =
  'AssetLifecycleCascadeWorkflow';

export interface AssetLifecycleCascadeWorkflowInput {
  readonly operationId: string;
  readonly nodeId: string;
  readonly action: CascadeLifecycleAction;
  readonly target: CascadeBindingTarget;
  readonly actorId: string;
  readonly requestId: string;
}

export type AssetLifecycleCascadeWorkflowContract = {
  run(
    ctx: restate.ObjectContext,
    input: AssetLifecycleCascadeWorkflowInput,
  ): Promise<CascadeExecutionOutcome>;
  getStatus(
    ctx: restate.ObjectSharedContext,
  ): Promise<CascadeExecutionOutcome | null>;
};

export function validCascadeWorkflowInput(
  value: unknown,
): value is AssetLifecycleCascadeWorkflowInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const input = value as Record<string, unknown>;
  const validStr = (v: unknown) =>
    typeof v === 'string' && v.length > 0 && v.length <= 512 && v.trim() === v;
  if (
    !validStr(input.operationId) ||
    !validStr(input.nodeId) ||
    !validStr(input.actorId) ||
    !validStr(input.requestId) ||
    (input.action !== 'UNMAP' &&
      input.action !== 'RETIRE' &&
      input.action !== 'PURGE')
  ) {
    return false;
  }
  const target = input.target;
  if (typeof target !== 'object' || target === null || Array.isArray(target)) {
    return false;
  }
  const t = target as Record<string, unknown>;
  return (
    validStr(t.bindingId) &&
    t.bindingId === `fleet:${String(t.invitationId)}` &&
    validStr(t.invitationId) &&
    validStr(t.installationId) &&
    validStr(t.fleetBindingId)
  );
}

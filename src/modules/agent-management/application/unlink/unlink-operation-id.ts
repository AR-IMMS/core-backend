import { createHash } from 'node:crypto';

/** Stable identity for one immutable binding, independent of caller or retry. */
export function unlinkOperationId(bindingId: string): string {
  return createHash('sha256')
    .update(JSON.stringify(['agent-management.unlink.workflow.v1', bindingId]))
    .digest('hex');
}

export const AGENT_LIFECYCLE_CASCADE_PORT = Symbol(
  'AGENT_LIFECYCLE_CASCADE_PORT',
);

export type CascadeLifecycleAction = 'UNMAP' | 'RETIRE' | 'PURGE';

export interface CascadeBindingTarget {
  readonly bindingId: string;
  readonly invitationId: string;
  readonly installationId: string;
  readonly fleetBindingId: string;
}

export type CascadeExecutionOutcome =
  | { readonly status: 'COMPLETED' }
  | { readonly status: 'ABORTED'; readonly rejectionCode: string }
  | {
      readonly status: 'PENDING';
      readonly operationId: string;
      readonly stage: 'PENDING_CASCADE' | 'RECONCILE_HOLD';
    };

export interface AgentLifecycleCascadePort {
  isCascadeUnlinkAvailable(): boolean;
  executeCascade(input: {
    readonly operationId: string;
    readonly nodeId: string;
    readonly action: CascadeLifecycleAction;
    readonly target: CascadeBindingTarget;
    readonly actor: {
      readonly actorId: string;
      readonly requestId: string;
    };
  }): Promise<CascadeExecutionOutcome>;
}

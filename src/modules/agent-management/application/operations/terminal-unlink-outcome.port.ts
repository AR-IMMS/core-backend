/** Immutable completion evidence, not workflow execution state. */
export interface TerminalUnlinkOutcome {
  readonly operationId: string;
  readonly bindingId: string;
  readonly nodeId: string;
  readonly stage: 'COMPLETED' | 'REJECTED' | 'RECONCILIATION_REQUIRED';
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly failureCode: string | null;
  readonly revokedAt?: string;
}

export interface TerminalUnlinkOutcomePort {
  find(operationId: string): Promise<TerminalUnlinkOutcome | null>;
  record(outcome: TerminalUnlinkOutcome): Promise<void>;
}

export const TERMINAL_UNLINK_OUTCOME_PORT = Symbol(
  'TERMINAL_UNLINK_OUTCOME_PORT',
);

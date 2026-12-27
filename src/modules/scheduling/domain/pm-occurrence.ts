import type { GuardrailFinding, PmOccurrenceStatus } from './scheduling.types';

export interface PmOccurrenceRecord {
  readonly occurrenceId: string;
  readonly scheduleId: string;
  readonly occurrenceKey: string;
  readonly scheduledStartAtUtc: Date;
  readonly scheduledEndAtUtc: Date;
  readonly dueAtUtc: Date;
  readonly status: PmOccurrenceStatus;
  readonly ticketId: number | null;
  readonly activityId: string | null;
  readonly windowId: string | null;
  readonly proposalId: string | null;
  readonly conflictFindings: readonly GuardrailFinding[];
  readonly updatedAtUtc: Date;
  readonly auditSequence: number;
}

import {
  SchedulingStateConflictError,
  SchedulingValidationError,
} from './scheduling.errors';
import type {
  ChangeFreezeStatus,
  SchedulingScopeType,
} from './scheduling.types';

export interface ChangeFreezeRecord {
  readonly freezeId: string;
  readonly title: string;
  readonly reason: string;
  readonly scopeType: SchedulingScopeType;
  readonly scopeIds: readonly string[];
  readonly startsAtUtc: Date;
  readonly endsAtUtc: Date;
  readonly status: ChangeFreezeStatus;
  readonly createdBy: string;
  readonly cancelledBy: string | null;
  readonly cancelReason: string | null;
  readonly createdAtUtc: Date;
  readonly updatedAtUtc: Date;
  readonly auditSequence: number;
}

export function createChangeFreeze(input: {
  readonly freezeId: string;
  readonly title: string;
  readonly reason: string;
  readonly scopeType: SchedulingScopeType;
  readonly scopeIds: readonly string[];
  readonly startsAtUtc: Date;
  readonly endsAtUtc: Date;
  readonly createdBy: string;
  readonly now: Date;
}): ChangeFreezeRecord {
  if (input.endsAtUtc.getTime() <= input.startsAtUtc.getTime()) {
    throw new SchedulingValidationError(
      'ChangeFreeze ends_at_utc must be after starts_at_utc',
    );
  }
  const uniqueScopeIds = [...new Set(input.scopeIds.map((id) => id.trim()))];
  if (uniqueScopeIds.length === 0) {
    throw new SchedulingValidationError(
      'ChangeFreeze requires at least one scope_id',
    );
  }

  return {
    freezeId: input.freezeId,
    title: input.title,
    reason: input.reason,
    scopeType: input.scopeType,
    scopeIds: uniqueScopeIds,
    startsAtUtc: input.startsAtUtc,
    endsAtUtc: input.endsAtUtc,
    status: 'ACTIVE',
    createdBy: input.createdBy,
    cancelledBy: null,
    cancelReason: null,
    createdAtUtc: input.now,
    updatedAtUtc: input.now,
    auditSequence: 1,
  };
}

export function cancelChangeFreeze(
  freeze: ChangeFreezeRecord,
  actorId: string,
  reason: string,
  now: Date,
): ChangeFreezeRecord {
  if (freeze.status !== 'ACTIVE') {
    throw new SchedulingStateConflictError(
      `Cannot cancel ChangeFreeze in status ${freeze.status}`,
    );
  }
  return {
    ...freeze,
    status: 'CANCELLED',
    cancelledBy: actorId,
    cancelReason: reason,
    updatedAtUtc: now,
  };
}

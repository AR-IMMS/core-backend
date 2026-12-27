import {
  SchedulingStateConflictError,
  SchedulingValidationError,
} from './scheduling.errors';
import type {
  GuardrailDecision,
  MaintenanceWindowSource,
  MaintenanceWindowStatus,
  SchedulingScopeType,
} from './scheduling.types';

export interface MaintenanceWindowRecord {
  readonly windowId: string;
  readonly title: string;
  readonly reason: string;
  readonly scopeType: SchedulingScopeType;
  readonly scopeIds: readonly string[];
  readonly resolvedAssetRefs: readonly string[];
  readonly startsAtUtc: Date;
  readonly endsAtUtc: Date;
  readonly status: MaintenanceWindowStatus;
  readonly source: MaintenanceWindowSource;
  readonly sourceRefId: string | null;
  readonly ticketId: number | null;
  readonly incidentId: string | null;
  readonly guardrailDecision: GuardrailDecision;
  readonly overrideReason: string | null;
  readonly suppressedAlertCount: number;
  readonly reconciledAlertCount: number;
  readonly reconciledAtUtc: Date | null;
  readonly createdBy: string;
  readonly createdAtUtc: Date;
  readonly updatedAtUtc: Date;
  readonly auditSequence: number;
}

export function createMaintenanceWindowRecord(input: {
  readonly windowId: string;
  readonly title: string;
  readonly reason: string;
  readonly scopeType: SchedulingScopeType;
  readonly scopeIds: readonly string[];
  readonly resolvedAssetRefs: readonly string[];
  readonly startsAtUtc: Date;
  readonly endsAtUtc: Date;
  readonly source: MaintenanceWindowSource;
  readonly sourceRefId: string | null;
  readonly ticketId: number | null;
  readonly incidentId: string | null;
  readonly guardrailDecision: GuardrailDecision;
  readonly overrideReason: string | null;
  readonly createdBy: string;
  readonly now: Date;
}): MaintenanceWindowRecord {
  if (input.endsAtUtc.getTime() <= input.startsAtUtc.getTime()) {
    throw new SchedulingValidationError(
      'MaintenanceWindow ends_at_utc must be after starts_at_utc',
    );
  }
  if (input.endsAtUtc.getTime() <= input.now.getTime()) {
    throw new SchedulingValidationError(
      'MaintenanceWindow ends_at_utc must be in the future',
    );
  }

  const initialStatus: MaintenanceWindowStatus =
    input.startsAtUtc.getTime() <= input.now.getTime() ? 'ACTIVE' : 'SCHEDULED';

  return {
    windowId: input.windowId,
    title: input.title,
    reason: input.reason,
    scopeType: input.scopeType,
    scopeIds: [...input.scopeIds],
    resolvedAssetRefs: [...input.resolvedAssetRefs],
    startsAtUtc: input.startsAtUtc,
    endsAtUtc: input.endsAtUtc,
    status: initialStatus,
    source: input.source,
    sourceRefId: input.sourceRefId,
    ticketId: input.ticketId,
    incidentId: input.incidentId,
    guardrailDecision: input.guardrailDecision,
    overrideReason: input.overrideReason,
    suppressedAlertCount: 0,
    reconciledAlertCount: 0,
    reconciledAtUtc: null,
    createdBy: input.createdBy,
    createdAtUtc: input.now,
    updatedAtUtc: input.now,
    auditSequence: 1,
  };
}

export function activateMaintenanceWindow(
  window: MaintenanceWindowRecord,
  now: Date,
): MaintenanceWindowRecord {
  if (window.status === 'ACTIVE') {
    return window;
  }
  if (window.status !== 'SCHEDULED') {
    throw new SchedulingStateConflictError(
      `Cannot activate MaintenanceWindow in status ${window.status}`,
    );
  }
  return {
    ...window,
    status: 'ACTIVE',
    updatedAtUtc: now,
  };
}

export function extendMaintenanceWindow(
  window: MaintenanceWindowRecord,
  newEndsAtUtc: Date,
  guardrailDecision: GuardrailDecision,
  overrideReason: string | null,
  now: Date,
): MaintenanceWindowRecord {
  if (window.status !== 'SCHEDULED' && window.status !== 'ACTIVE') {
    throw new SchedulingStateConflictError(
      `Cannot extend MaintenanceWindow in status ${window.status}`,
    );
  }
  if (newEndsAtUtc.getTime() <= window.endsAtUtc.getTime()) {
    throw new SchedulingValidationError(
      'new_ends_at_utc must be later than current ends_at_utc',
    );
  }
  return {
    ...window,
    endsAtUtc: newEndsAtUtc,
    guardrailDecision:
      guardrailDecision === 'HARD_BLOCK_OVERRIDDEN'
        ? 'HARD_BLOCK_OVERRIDDEN'
        : window.guardrailDecision,
    overrideReason: overrideReason ?? window.overrideReason,
    updatedAtUtc: now,
  };
}

export function completeMaintenanceWindow(
  window: MaintenanceWindowRecord,
  now: Date,
): MaintenanceWindowRecord {
  if (window.status === 'COMPLETED') {
    return window;
  }
  if (window.status !== 'ACTIVE' && window.status !== 'SCHEDULED') {
    throw new SchedulingStateConflictError(
      `Cannot complete MaintenanceWindow in status ${window.status}`,
    );
  }
  return {
    ...window,
    status: 'COMPLETED',
    endsAtUtc:
      now.getTime() < window.endsAtUtc.getTime() ? now : window.endsAtUtc,
    updatedAtUtc: now,
  };
}

export function cancelMaintenanceWindow(
  window: MaintenanceWindowRecord,
  now: Date,
): MaintenanceWindowRecord {
  if (window.status === 'CANCELLED') {
    return window;
  }
  if (window.status !== 'SCHEDULED' && window.status !== 'ACTIVE') {
    throw new SchedulingStateConflictError(
      `Cannot cancel MaintenanceWindow in status ${window.status}`,
    );
  }
  return {
    ...window,
    status: 'CANCELLED',
    updatedAtUtc: now,
  };
}

export function recordWindowReconciliation(
  window: MaintenanceWindowRecord,
  reconciledCount: number,
  reconciledAtUtc: Date,
): MaintenanceWindowRecord {
  return {
    ...window,
    reconciledAlertCount: reconciledCount,
    reconciledAtUtc,
    updatedAtUtc: reconciledAtUtc,
  };
}

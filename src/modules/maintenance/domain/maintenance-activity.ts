import type {
  MaintenanceOutcome,
  MaintenanceStatus,
  MaintenanceStepStatus,
} from '../contracts/v1/maintenance-activity.v1';
import {
  MaintenanceStateConflictError,
  MaintenanceStepNotFoundError,
} from './maintenance.errors';

/** Checklist step owned by a Maintenance Activity. */
export interface MaintenanceStepRecord {
  readonly stepId: string;
  readonly title: string;
  readonly runbookRef: string | null;
  readonly status: MaintenanceStepStatus;
  readonly note: string | null;
  readonly recordedBy: string | null;
  readonly recordedAt: Date | null;
}

/** QR verification entry recorded during field work. */
export interface MaintenanceQrVerificationRecord {
  readonly verificationId: string;
  readonly assetId: string | null;
  readonly qrValue: string;
  readonly matched: boolean;
  readonly resolvedTargetType: 'asset' | 'rack' | null;
  readonly resolvedTargetId: string | null;
  readonly verifiedBy: string;
  readonly verifiedAt: Date;
}

/** Evidence reference attached to a Maintenance Activity or step. */
export interface MaintenanceEvidenceRefRecord {
  readonly evidenceId: string;
  readonly ref: string;
  readonly label: string | null;
  readonly mediaType: string | null;
  readonly stepId: string | null;
  readonly addedBy: string;
  readonly addedAt: Date;
}

/** Aggregate record for a Ticket-driven Maintenance Activity. */
export interface MaintenanceActivityRecord {
  readonly activityId: string;
  readonly ticketId: number;
  readonly incidentId: string | null;
  readonly title: string;
  readonly description: string | null;
  readonly status: MaintenanceStatus;
  readonly assetIds: readonly string[];
  readonly requiresAssetLock: boolean;
  readonly steps: readonly MaintenanceStepRecord[];
  readonly qrVerifications?: readonly MaintenanceQrVerificationRecord[];
  readonly evidenceRefs?: readonly MaintenanceEvidenceRefRecord[];
  readonly outcome: MaintenanceOutcome | null;
  readonly outcomeNote: string | null;
  readonly abortReason: string | null;
  readonly cancelReason: string | null;
  readonly assignedTo: string | null;
  readonly scheduleId: string | null;
  readonly occurrenceId: string | null;
  readonly maintenanceWindowId: string | null;
  readonly scheduledStartAtUtc: Date | null;
  readonly scheduledEndAtUtc: Date | null;
  readonly dueAtUtc: Date | null;
  readonly createdBy: string;
  readonly startedBy: string | null;
  readonly completedBy: string | null;
  readonly createdAt: Date;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly updatedAt: Date;
  readonly auditSequence: number;
}

/**
 * Approved Maintenance Activity lifecycle transitions:
 * - `PLANNED` -> `IN_PROGRESS` (technician starts work)
 * - `PLANNED` -> `CANCELLED` (authorized cancellation)
 * - `IN_PROGRESS` -> `COMPLETED` (outcome qualified)
 * - `IN_PROGRESS` -> `ABORTED` (authorized abort; never auto-unlocks assets)
 */
const ALLOWED_TRANSITIONS: Readonly<
  Record<MaintenanceStatus, readonly MaintenanceStatus[]>
> = {
  PLANNED: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['COMPLETED', 'ABORTED'],
  COMPLETED: [],
  ABORTED: [],
  CANCELLED: [],
};

/** Throws `MaintenanceStateConflictError` if the transition is disallowed. */
export function assertMaintenanceTransition(
  current: MaintenanceStatus,
  target: MaintenanceStatus,
): void {
  if (!ALLOWED_TRANSITIONS[current].includes(target)) {
    throw new MaintenanceStateConflictError(
      `Cannot transition Maintenance Activity from ${current} to ${target}`,
    );
  }
}

/** Returns true for terminal Maintenance Activity states. */
export function isTerminalMaintenanceStatus(
  status: MaintenanceStatus,
): boolean {
  return (
    status === 'COMPLETED' || status === 'ABORTED' || status === 'CANCELLED'
  );
}

/** Transitions a `PLANNED` activity to `IN_PROGRESS`. */
export function startMaintenanceActivity(
  activity: MaintenanceActivityRecord,
  actorId: string,
  startedAt: Date,
): MaintenanceActivityRecord {
  assertMaintenanceTransition(activity.status, 'IN_PROGRESS');
  return {
    ...activity,
    status: 'IN_PROGRESS',
    startedBy: actorId,
    startedAt,
    updatedAt: startedAt,
  };
}

/** Records a step execution result; allowed only while `IN_PROGRESS`. */
export function recordMaintenanceStep(
  activity: MaintenanceActivityRecord,
  stepId: string,
  status: MaintenanceStepStatus,
  note: string | null,
  actorId: string,
  recordedAt: Date,
): MaintenanceActivityRecord {
  if (activity.status !== 'IN_PROGRESS') {
    throw new MaintenanceStateConflictError(
      `Cannot record checklist step while Maintenance Activity is ${activity.status}`,
    );
  }
  const index = activity.steps.findIndex((step) => step.stepId === stepId);
  if (index === -1) {
    throw new MaintenanceStepNotFoundError(activity.activityId, stepId);
  }
  const updatedSteps = activity.steps.map((step, i) =>
    i === index
      ? {
          ...step,
          status,
          note,
          recordedBy: actorId,
          recordedAt,
        }
      : step,
  );
  return {
    ...activity,
    steps: updatedSteps,
    updatedAt: recordedAt,
  };
}

/** Transitions an `IN_PROGRESS` activity to `COMPLETED` with a qualified outcome. */
export function completeMaintenanceActivity(
  activity: MaintenanceActivityRecord,
  outcome: MaintenanceOutcome,
  outcomeNote: string | null,
  actorId: string,
  completedAt: Date,
): MaintenanceActivityRecord {
  assertMaintenanceTransition(activity.status, 'COMPLETED');
  return {
    ...activity,
    status: 'COMPLETED',
    outcome,
    outcomeNote,
    completedBy: actorId,
    completedAt,
    updatedAt: completedAt,
  };
}

/** Transitions an `IN_PROGRESS` activity to `ABORTED` without auto-unlocking assets. */
export function abortMaintenanceActivity(
  activity: MaintenanceActivityRecord,
  reason: string,
  abortedAt: Date,
): MaintenanceActivityRecord {
  assertMaintenanceTransition(activity.status, 'ABORTED');
  return {
    ...activity,
    status: 'ABORTED',
    abortReason: reason,
    completedAt: abortedAt,
    updatedAt: abortedAt,
  };
}

/** Transitions a `PLANNED` activity to `CANCELLED` without touching asset states. */
export function cancelMaintenanceActivity(
  activity: MaintenanceActivityRecord,
  reason: string,
  cancelledAt: Date,
): MaintenanceActivityRecord {
  assertMaintenanceTransition(activity.status, 'CANCELLED');
  return {
    ...activity,
    status: 'CANCELLED',
    cancelReason: reason,
    completedAt: cancelledAt,
    updatedAt: cancelledAt,
  };
}

/** Appends a QR verification record; allowed only while `IN_PROGRESS`. */
export function appendMaintenanceQrVerification(
  activity: MaintenanceActivityRecord,
  verification: MaintenanceQrVerificationRecord,
): MaintenanceActivityRecord {
  if (activity.status !== 'IN_PROGRESS') {
    throw new MaintenanceStateConflictError(
      `Cannot record QR verification while Maintenance Activity is ${activity.status}`,
    );
  }
  return {
    ...activity,
    qrVerifications: [...(activity.qrVerifications ?? []), verification],
    updatedAt: verification.verifiedAt,
  };
}

/** Appends an evidence reference; allowed only while `IN_PROGRESS`. */
export function appendMaintenanceEvidenceRef(
  activity: MaintenanceActivityRecord,
  evidence: MaintenanceEvidenceRefRecord,
): MaintenanceActivityRecord {
  if (activity.status !== 'IN_PROGRESS') {
    throw new MaintenanceStateConflictError(
      `Cannot attach evidence while Maintenance Activity is ${activity.status}`,
    );
  }
  if (
    evidence.stepId !== null &&
    !activity.steps.some((step) => step.stepId === evidence.stepId)
  ) {
    throw new MaintenanceStepNotFoundError(
      activity.activityId,
      evidence.stepId,
    );
  }
  return {
    ...activity,
    evidenceRefs: [...(activity.evidenceRefs ?? []), evidence],
    updatedAt: evidence.addedAt,
  };
}

import { SchedulingValidationError } from './scheduling.errors';
import type {
  PreferredHourWindow,
  ProactiveScanMode,
} from './scheduling.types';

export const DEFAULT_SCHEDULING_POLICY_ID = 'pol-default';

export interface SchedulingPolicyRecord {
  readonly policyId: string;
  readonly timezone: string;
  readonly preferredHours: readonly PreferredHourWindow[];
  readonly maxConcurrentWindowsPerRack: number;
  readonly defaultLeadTimeMinutes: number;
  readonly proactiveScanMode: ProactiveScanMode;
  readonly proactiveScanCron: string | null;
  readonly updatedBy: string | null;
  readonly updatedAtUtc: Date;
  readonly auditSequence: number;
}

export function createDefaultSchedulingPolicy(
  timezone: string,
  now: Date,
): SchedulingPolicyRecord {
  return {
    policyId: DEFAULT_SCHEDULING_POLICY_ID,
    timezone,
    preferredHours: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
      dayOfWeek,
      startHhmm: '02:00',
      endHhmm: '05:00',
    })),
    maxConcurrentWindowsPerRack: 2,
    defaultLeadTimeMinutes: 1440,
    proactiveScanMode: 'MANUAL_ONLY',
    proactiveScanCron: null,
    updatedBy: null,
    updatedAtUtc: now,
    auditSequence: 1,
  };
}

export function updateSchedulingPolicy(
  current: SchedulingPolicyRecord,
  input: {
    readonly preferredHours: readonly PreferredHourWindow[];
    readonly maxConcurrentWindowsPerRack: number;
    readonly defaultLeadTimeMinutes: number;
    readonly proactiveScanMode: ProactiveScanMode;
    readonly proactiveScanCron: string | null;
  },
  actorId: string,
  now: Date,
): SchedulingPolicyRecord {
  for (const slot of input.preferredHours) {
    if (slot.startHhmm >= slot.endHhmm) {
      throw new SchedulingValidationError(
        `Preferred hour window start "${slot.startHhmm}" must be before end "${slot.endHhmm}"`,
      );
    }
  }

  const cron = input.proactiveScanCron?.trim() || null;
  if (input.proactiveScanMode === 'SCHEDULED' && !cron) {
    throw new SchedulingValidationError(
      'proactive_scan_cron is required when proactive_scan_mode is SCHEDULED',
    );
  }

  return {
    ...current,
    preferredHours: [...input.preferredHours],
    maxConcurrentWindowsPerRack: input.maxConcurrentWindowsPerRack,
    defaultLeadTimeMinutes: input.defaultLeadTimeMinutes,
    proactiveScanMode: input.proactiveScanMode,
    proactiveScanCron: cron,
    updatedBy: actorId,
    updatedAtUtc: now,
  };
}

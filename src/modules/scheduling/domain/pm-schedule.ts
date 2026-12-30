import { SchedulingValidationError } from './scheduling.errors';
import type {
  AssetLockPolicy,
  PmChecklistTemplateItem,
  PmOverlapPolicy,
  PmScheduleStatus,
  SchedulingScopeType,
  WindowPolicy,
} from './scheduling.types';

export interface PmScheduleRecord {
  readonly scheduleId: string;
  readonly title: string;
  readonly description: string | null;
  readonly scopeType: SchedulingScopeType;
  readonly scopeIds: readonly string[];
  readonly rrule: string;
  readonly leadTimeMinutes: number;
  readonly durationMinutes: number;
  readonly overlapPolicy: PmOverlapPolicy;
  readonly windowPolicy: WindowPolicy;
  readonly assetLockPolicy: AssetLockPolicy;
  readonly checklistTemplate: readonly PmChecklistTemplateItem[];
  readonly defaultBusinessOwnerUserId: string;
  readonly defaultAssigneeUserId: string;
  readonly assigneeRole: string | null;
  readonly priorityId: number;
  readonly status: PmScheduleStatus;
  readonly nextRunAtUtc: Date | null;
  readonly createdBy: string;
  readonly createdAtUtc: Date;
  readonly updatedAtUtc: Date;
  readonly auditSequence: number;
}

export function createPmScheduleRecord(input: {
  readonly scheduleId: string;
  readonly title: string;
  readonly description: string | null;
  readonly scopeType: SchedulingScopeType;
  readonly scopeIds: readonly string[];
  readonly rrule: string;
  readonly leadTimeMinutes: number;
  readonly durationMinutes: number;
  readonly overlapPolicy: PmOverlapPolicy;
  readonly windowPolicy: WindowPolicy;
  readonly assetLockPolicy: AssetLockPolicy;
  readonly checklistTemplate: readonly PmChecklistTemplateItem[];
  readonly defaultBusinessOwnerUserId: string;
  readonly defaultAssigneeUserId: string;
  readonly assigneeRole: string | null;
  readonly priorityId: number;
  readonly nextRunAtUtc: Date | null;
  readonly createdBy: string;
  readonly now: Date;
}): PmScheduleRecord {
  const uniqueScopeIds = [...new Set(input.scopeIds.map((id) => id.trim()))];
  if (uniqueScopeIds.length === 0) {
    throw new SchedulingValidationError(
      'PmSchedule requires at least one scope_id',
    );
  }
  return {
    scheduleId: input.scheduleId,
    title: input.title,
    description: input.description,
    scopeType: input.scopeType,
    scopeIds: uniqueScopeIds,
    rrule: input.rrule,
    leadTimeMinutes: input.leadTimeMinutes,
    durationMinutes: input.durationMinutes,
    overlapPolicy: input.overlapPolicy,
    windowPolicy: input.windowPolicy,
    assetLockPolicy: input.assetLockPolicy,
    checklistTemplate: input.checklistTemplate.map((item, index) => ({
      stepId: item.stepId?.trim() || `step-${index + 1}`,
      title: item.title,
      runbookRef: item.runbookRef,
    })),
    defaultBusinessOwnerUserId: input.defaultBusinessOwnerUserId,
    defaultAssigneeUserId: input.defaultAssigneeUserId,
    assigneeRole: input.assigneeRole,
    priorityId: input.priorityId,
    status: 'ACTIVE',
    nextRunAtUtc: input.nextRunAtUtc,
    createdBy: input.createdBy,
    createdAtUtc: input.now,
    updatedAtUtc: input.now,
    auditSequence: 1,
  };
}

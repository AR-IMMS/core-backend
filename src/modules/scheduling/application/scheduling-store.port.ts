import type { UnitOfWorkContext } from '@platform/events';
import type { ChangeFreezeRecord } from '../domain/change-freeze';
import type { MaintenanceWindowRecord } from '../domain/maintenance-window';
import type { PmOccurrenceRecord } from '../domain/pm-occurrence';
import type { PmScheduleRecord } from '../domain/pm-schedule';
import type { ScheduleProposalRecord } from '../domain/schedule-proposal';
import type { SchedulingPolicyRecord } from '../domain/scheduling-policy';
import type {
  ChangeFreezeStatus,
  MaintenanceWindowStatus,
  PmOccurrenceStatus,
  PmScheduleStatus,
  ProposalStatus,
  ProposalTriggerSource,
} from '../domain/scheduling.types';

export interface SchedulingIdempotencyRecord {
  readonly key: string;
  readonly operation: string;
  readonly payloadHash: string;
  readonly responsePayload: Readonly<Record<string, unknown>>;
}

export interface ListChangeFreezesFilter {
  readonly afterFreezeId?: string;
  readonly pageSize: number;
  readonly status?: ChangeFreezeStatus;
  readonly fromUtc?: Date;
  readonly toUtc?: Date;
}

export interface ListMaintenanceWindowsFilter {
  readonly afterWindowId?: string;
  readonly pageSize: number;
  readonly siteId?: string;
  readonly roomId?: string;
  readonly rackId?: string;
  readonly assetId?: string;
  readonly status?: MaintenanceWindowStatus;
  readonly fromUtc?: Date;
  readonly toUtc?: Date;
}

export interface ListPmSchedulesFilter {
  readonly afterScheduleId?: string;
  readonly pageSize: number;
  readonly status?: PmScheduleStatus;
}

export interface ListPmOccurrencesFilter {
  readonly scheduleId: string;
  readonly afterOccurrenceId?: string;
  readonly pageSize: number;
  readonly status?: PmOccurrenceStatus;
}

export interface ListScheduleProposalsFilter {
  readonly afterProposalId?: string;
  readonly pageSize: number;
  readonly status?: ProposalStatus;
  readonly triggerSource?: ProposalTriggerSource;
  readonly incidentId?: string;
}

export interface SchedulingStorePort {
  // Policy
  findPolicy(
    policyId: string,
    context?: UnitOfWorkContext,
  ): Promise<SchedulingPolicyRecord | null>;
  savePolicy(
    policy: SchedulingPolicyRecord,
    context: UnitOfWorkContext,
  ): Promise<SchedulingPolicyRecord>;

  // Change Freezes
  findChangeFreezeById(
    freezeId: string,
    context?: UnitOfWorkContext,
  ): Promise<ChangeFreezeRecord | null>;
  saveChangeFreeze(
    freeze: ChangeFreezeRecord,
    context: UnitOfWorkContext,
  ): Promise<ChangeFreezeRecord>;
  listChangeFreezes(filter: ListChangeFreezesFilter): Promise<{
    readonly items: readonly ChangeFreezeRecord[];
    readonly nextCursor: string | null;
  }>;
  findOverlappingActiveFreezes(
    startsAtUtc: Date,
    endsAtUtc: Date,
    context?: UnitOfWorkContext,
  ): Promise<readonly ChangeFreezeRecord[]>;

  // Maintenance Windows
  findWindowById(
    windowId: string,
    context?: UnitOfWorkContext,
  ): Promise<MaintenanceWindowRecord | null>;
  saveWindow(
    window: MaintenanceWindowRecord,
    context: UnitOfWorkContext,
  ): Promise<MaintenanceWindowRecord>;
  listWindows(filter: ListMaintenanceWindowsFilter): Promise<{
    readonly items: readonly MaintenanceWindowRecord[];
    readonly nextCursor: string | null;
  }>;
  findOverlappingWindows(
    startsAtUtc: Date,
    endsAtUtc: Date,
    context?: UnitOfWorkContext,
  ): Promise<readonly MaintenanceWindowRecord[]>;
  findActiveWindowsCoveringTarget(input: {
    readonly assetRef: string;
    readonly siteId: string | null;
    readonly roomId: string | null;
    readonly rackId: string | null;
    readonly evaluatedAtUtc: Date;
  }): Promise<readonly MaintenanceWindowRecord[]>;
  incrementSuppressedAlertCount(
    windowId: string,
    delta: number,
    context?: UnitOfWorkContext,
  ): Promise<void>;

  // PM Schedules & Occurrences
  findPmScheduleById(
    scheduleId: string,
    context?: UnitOfWorkContext,
  ): Promise<PmScheduleRecord | null>;
  savePmSchedule(
    schedule: PmScheduleRecord,
    context: UnitOfWorkContext,
  ): Promise<PmScheduleRecord>;
  listPmSchedules(filter: ListPmSchedulesFilter): Promise<{
    readonly items: readonly PmScheduleRecord[];
    readonly nextCursor: string | null;
  }>;
  findOccurrenceByKey(
    scheduleId: string,
    occurrenceKey: string,
    context?: UnitOfWorkContext,
  ): Promise<PmOccurrenceRecord | null>;
  findLatestOccurrenceForSchedule(
    scheduleId: string,
    context?: UnitOfWorkContext,
  ): Promise<PmOccurrenceRecord | null>;
  saveOccurrence(
    occurrence: PmOccurrenceRecord,
    context: UnitOfWorkContext,
  ): Promise<PmOccurrenceRecord>;
  listOccurrences(filter: ListPmOccurrencesFilter): Promise<{
    readonly items: readonly PmOccurrenceRecord[];
    readonly nextCursor: string | null;
  }>;
  listUpcomingOccurrences(
    fromUtc: Date,
    toUtc: Date,
  ): Promise<readonly PmOccurrenceRecord[]>;

  // Schedule Proposals
  findProposalById(
    proposalId: string,
    context?: UnitOfWorkContext,
  ): Promise<ScheduleProposalRecord | null>;
  saveProposal(
    proposal: ScheduleProposalRecord,
    context: UnitOfWorkContext,
  ): Promise<ScheduleProposalRecord>;
  listProposals(filter: ListScheduleProposalsFilter): Promise<{
    readonly items: readonly ScheduleProposalRecord[];
    readonly nextCursor: string | null;
  }>;

  // Idempotency
  findIdempotency(
    key: string,
    operation: string,
    context?: UnitOfWorkContext,
  ): Promise<SchedulingIdempotencyRecord | null>;
  saveIdempotency(
    record: SchedulingIdempotencyRecord,
    context: UnitOfWorkContext,
  ): Promise<void>;
}

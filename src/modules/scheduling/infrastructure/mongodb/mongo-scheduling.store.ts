import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { ClientSession } from 'mongoose';
import type { UnitOfWorkContext } from '@platform/events';
import type {
  ListChangeFreezesFilter,
  ListMaintenanceWindowsFilter,
  ListPmOccurrencesFilter,
  ListPmSchedulesFilter,
  ListScheduleProposalsFilter,
  SchedulingIdempotencyRecord,
  SchedulingStorePort,
} from '../../application/scheduling-store.port';
import type { ChangeFreezeRecord } from '../../domain/change-freeze';
import type { MaintenanceWindowRecord } from '../../domain/maintenance-window';
import type { PmOccurrenceRecord } from '../../domain/pm-occurrence';
import type { PmScheduleRecord } from '../../domain/pm-schedule';
import type { ScheduleProposalRecord } from '../../domain/schedule-proposal';
import type { SchedulingPolicyRecord } from '../../domain/scheduling-policy';
import type {
  AssetLockPolicy,
  CandidateSlot,
  ChangeFreezeStatus,
  FallbackReasonCode,
  GuardrailDecision,
  GuardrailFinding,
  GuardrailFindingCode,
  GuardrailSeverity,
  MaintenanceWindowSource,
  MaintenanceWindowStatus,
  PmChecklistTemplateItem,
  PmOccurrenceStatus,
  PmOverlapPolicy,
  PmScheduleStatus,
  PreferredHourWindow,
  ProactiveScanMode,
  ProposalCitation,
  ProposalStatus,
  ProposalTriggerSource,
  ProposalUrgency,
  SchedulingScopeType,
  SynthesisMode,
  WindowPolicy,
} from '../../domain/scheduling.types';
import {
  SCHEDULING_CHANGE_FREEZE_MODEL,
  SCHEDULING_IDEMPOTENCY_MODEL,
  SCHEDULING_PM_OCCURRENCE_MODEL,
  SCHEDULING_PM_SCHEDULE_MODEL,
  SCHEDULING_POLICY_MODEL,
  SCHEDULING_PROPOSAL_MODEL,
  SCHEDULING_WINDOW_MODEL,
  type SchedulingChangeFreezeEntry,
  type SchedulingIdempotencyEntry,
  type SchedulingMaintenanceWindowEntry,
  type SchedulingPmOccurrenceEntry,
  type SchedulingPmScheduleEntry,
  type SchedulingPolicyEntry,
  type SchedulingProposalEntry,
} from './scheduling.schemas';

interface LeanExec<TResult> {
  exec(): Promise<TResult>;
}

interface MongoQuery<TResult> {
  session(session: ClientSession): MongoQuery<TResult>;
  sort(fields: Record<string, 1 | -1>): MongoQuery<TResult>;
  limit(n: number): MongoQuery<TResult>;
  lean(): LeanExec<TResult>;
  exec(): Promise<TResult>;
}

interface MongooseCrudModel<TDoc> {
  find(filter: Record<string, unknown>): MongoQuery<TDoc[]>;
  findOne(filter: Record<string, unknown>): MongoQuery<TDoc | null>;
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: {
      readonly upsert?: boolean;
      readonly returnDocument?: 'before' | 'after';
      readonly session?: ClientSession;
    },
  ): MongoQuery<TDoc | null>;
  create(
    docs: readonly TDoc[],
    options?: { readonly session?: ClientSession },
  ): Promise<TDoc[]>;
}

@Injectable()
export class MongoSchedulingStore implements SchedulingStorePort {
  constructor(
    @InjectModel(SCHEDULING_POLICY_MODEL)
    private readonly policies: MongooseCrudModel<SchedulingPolicyEntry>,
    @InjectModel(SCHEDULING_CHANGE_FREEZE_MODEL)
    private readonly freezes: MongooseCrudModel<SchedulingChangeFreezeEntry>,
    @InjectModel(SCHEDULING_WINDOW_MODEL)
    private readonly windows: MongooseCrudModel<SchedulingMaintenanceWindowEntry>,
    @InjectModel(SCHEDULING_PM_SCHEDULE_MODEL)
    private readonly schedules: MongooseCrudModel<SchedulingPmScheduleEntry>,
    @InjectModel(SCHEDULING_PM_OCCURRENCE_MODEL)
    private readonly occurrences: MongooseCrudModel<SchedulingPmOccurrenceEntry>,
    @InjectModel(SCHEDULING_PROPOSAL_MODEL)
    private readonly proposals: MongooseCrudModel<SchedulingProposalEntry>,
    @InjectModel(SCHEDULING_IDEMPOTENCY_MODEL)
    private readonly idempotency: MongooseCrudModel<SchedulingIdempotencyEntry>,
  ) {}

  async findPolicy(
    policyId: string,
    context?: UnitOfWorkContext,
  ): Promise<SchedulingPolicyRecord | null> {
    let q = this.policies.findOne({ policyId });
    if (context) q = q.session(context as unknown as ClientSession);
    const found = await q.lean().exec();
    return found ? toPolicyRecord(found) : null;
  }

  async savePolicy(
    policy: SchedulingPolicyRecord,
    context: UnitOfWorkContext,
  ): Promise<SchedulingPolicyRecord> {
    const session = context as unknown as ClientSession;
    const saved = await this.policies
      .findOneAndUpdate(
        { policyId: policy.policyId },
        {
          $set: {
            timezone: policy.timezone,
            preferredHours: policy.preferredHours.map((h) => ({
              dayOfWeek: h.dayOfWeek,
              startHhmm: h.startHhmm,
              endHhmm: h.endHhmm,
            })),
            maxConcurrentWindowsPerRack: policy.maxConcurrentWindowsPerRack,
            defaultLeadTimeMinutes: policy.defaultLeadTimeMinutes,
            proactiveScanMode: policy.proactiveScanMode,
            proactiveScanCron: policy.proactiveScanCron,
            updatedBy: policy.updatedBy,
            updatedAtUtc: policy.updatedAtUtc,
          },
          $setOnInsert: { policyId: policy.policyId },
          $inc: { auditSequence: 1 },
        },
        { upsert: true, returnDocument: 'after', session },
      )
      .lean()
      .exec();
    if (!saved)
      throw new Error(`Failed to persist policy "${policy.policyId}"`);
    return toPolicyRecord(saved);
  }

  async findChangeFreezeById(
    freezeId: string,
    context?: UnitOfWorkContext,
  ): Promise<ChangeFreezeRecord | null> {
    let q = this.freezes.findOne({ freezeId });
    if (context) q = q.session(context as unknown as ClientSession);
    const found = await q.lean().exec();
    return found ? toFreezeRecord(found) : null;
  }

  async saveChangeFreeze(
    freeze: ChangeFreezeRecord,
    context: UnitOfWorkContext,
  ): Promise<ChangeFreezeRecord> {
    const session = context as unknown as ClientSession;
    const saved = await this.freezes
      .findOneAndUpdate(
        { freezeId: freeze.freezeId },
        {
          $set: {
            title: freeze.title,
            reason: freeze.reason,
            scopeType: freeze.scopeType,
            scopeIds: [...freeze.scopeIds],
            startsAtUtc: freeze.startsAtUtc,
            endsAtUtc: freeze.endsAtUtc,
            status: freeze.status,
            cancelledBy: freeze.cancelledBy,
            cancelReason: freeze.cancelReason,
            updatedAtUtc: freeze.updatedAtUtc,
          },
          $setOnInsert: {
            freezeId: freeze.freezeId,
            createdBy: freeze.createdBy,
            createdAtUtc: freeze.createdAtUtc,
          },
          $inc: { auditSequence: 1 },
        },
        { upsert: true, returnDocument: 'after', session },
      )
      .lean()
      .exec();
    if (!saved)
      throw new Error(`Failed to persist freeze "${freeze.freezeId}"`);
    return toFreezeRecord(saved);
  }

  async listChangeFreezes(filter: ListChangeFreezesFilter) {
    const query: Record<string, unknown> = {};
    if (filter.afterFreezeId) query.freezeId = { $gt: filter.afterFreezeId };
    if (filter.status) query.status = filter.status;
    if (filter.fromUtc || filter.toUtc) {
      if (filter.toUtc) query.startsAtUtc = { $lt: filter.toUtc };
      if (filter.fromUtc) query.endsAtUtc = { $gt: filter.fromUtc };
    }
    const docs = await this.freezes
      .find(query)
      .sort({ freezeId: 1 })
      .limit(filter.pageSize + 1)
      .lean()
      .exec();
    const hasMore = docs.length > filter.pageSize;
    const pageDocs = hasMore ? docs.slice(0, filter.pageSize) : docs;
    return {
      items: pageDocs.map(toFreezeRecord),
      nextCursor: hasMore ? pageDocs[pageDocs.length - 1].freezeId : null,
    };
  }

  async findOverlappingActiveFreezes(
    startsAtUtc: Date,
    endsAtUtc: Date,
    context?: UnitOfWorkContext,
  ): Promise<readonly ChangeFreezeRecord[]> {
    let q = this.freezes.find({
      status: 'ACTIVE',
      startsAtUtc: { $lt: endsAtUtc },
      endsAtUtc: { $gt: startsAtUtc },
    });
    if (context) q = q.session(context as unknown as ClientSession);
    const docs = await q.lean().exec();
    return docs.map(toFreezeRecord);
  }

  async findWindowById(
    windowId: string,
    context?: UnitOfWorkContext,
  ): Promise<MaintenanceWindowRecord | null> {
    let q = this.windows.findOne({ windowId });
    if (context) q = q.session(context as unknown as ClientSession);
    const found = await q.lean().exec();
    return found ? toWindowRecord(found) : null;
  }

  async saveWindow(
    window: MaintenanceWindowRecord,
    context: UnitOfWorkContext,
  ): Promise<MaintenanceWindowRecord> {
    const session = context as unknown as ClientSession;
    const saved = await this.windows
      .findOneAndUpdate(
        { windowId: window.windowId },
        {
          $set: {
            title: window.title,
            reason: window.reason,
            scopeType: window.scopeType,
            scopeIds: [...window.scopeIds],
            resolvedAssetRefs: [...window.resolvedAssetRefs],
            startsAtUtc: window.startsAtUtc,
            endsAtUtc: window.endsAtUtc,
            status: window.status,
            source: window.source,
            sourceRefId: window.sourceRefId,
            ticketId: window.ticketId,
            incidentId: window.incidentId,
            guardrailDecision: window.guardrailDecision,
            overrideReason: window.overrideReason,
            suppressedAlertCount: window.suppressedAlertCount,
            reconciledAlertCount: window.reconciledAlertCount,
            reconciledAtUtc: window.reconciledAtUtc,
            updatedAtUtc: window.updatedAtUtc,
          },
          $setOnInsert: {
            windowId: window.windowId,
            createdBy: window.createdBy,
            createdAtUtc: window.createdAtUtc,
          },
          $inc: { auditSequence: 1 },
        },
        { upsert: true, returnDocument: 'after', session },
      )
      .lean()
      .exec();
    if (!saved)
      throw new Error(`Failed to persist window "${window.windowId}"`);
    return toWindowRecord(saved);
  }

  async incrementSuppressedAlertCount(
    windowId: string,
    delta: number,
    context?: UnitOfWorkContext,
  ): Promise<void> {
    if (delta <= 0) {
      return;
    }
    const session = context as unknown as ClientSession | undefined;
    await this.windows
      .findOneAndUpdate(
        { windowId },
        {
          $inc: { suppressedAlertCount: delta },
          $set: { updatedAtUtc: new Date() },
        },
        { session },
      )
      .exec();
  }

  async listWindows(filter: ListMaintenanceWindowsFilter) {
    const andConditions: Record<string, unknown>[] = [];
    if (filter.afterWindowId) {
      andConditions.push({ windowId: { $gt: filter.afterWindowId } });
    }
    if (filter.status) {
      andConditions.push({ status: filter.status });
    }
    if (filter.siteId) {
      andConditions.push({ scopeType: 'SITE', scopeIds: filter.siteId });
    }
    if (filter.roomId) {
      andConditions.push({ scopeType: 'ROOM', scopeIds: filter.roomId });
    }
    if (filter.rackId) {
      andConditions.push({ scopeType: 'RACK', scopeIds: filter.rackId });
    }
    if (filter.assetId) {
      const ref = filter.assetId.startsWith('asset:')
        ? filter.assetId
        : `asset:${filter.assetId}`;
      andConditions.push({
        $or: [{ resolvedAssetRefs: ref }, { scopeIds: filter.assetId }],
      });
    }
    if (filter.toUtc) {
      andConditions.push({ startsAtUtc: { $lt: filter.toUtc } });
    }
    if (filter.fromUtc) {
      andConditions.push({ endsAtUtc: { $gt: filter.fromUtc } });
    }

    const query =
      andConditions.length === 0
        ? {}
        : andConditions.length === 1
          ? andConditions[0]
          : { $and: andConditions };

    const docs = await this.windows
      .find(query)
      .sort({ windowId: 1 })
      .limit(filter.pageSize + 1)
      .lean()
      .exec();
    const hasMore = docs.length > filter.pageSize;
    const pageDocs = hasMore ? docs.slice(0, filter.pageSize) : docs;
    return {
      items: pageDocs.map(toWindowRecord),
      nextCursor: hasMore ? pageDocs[pageDocs.length - 1].windowId : null,
    };
  }

  async findOverlappingWindows(
    startsAtUtc: Date,
    endsAtUtc: Date,
    context?: UnitOfWorkContext,
  ): Promise<readonly MaintenanceWindowRecord[]> {
    let q = this.windows.find({
      status: { $in: ['SCHEDULED', 'ACTIVE'] },
      startsAtUtc: { $lt: endsAtUtc },
      endsAtUtc: { $gt: startsAtUtc },
    });
    if (context) q = q.session(context as unknown as ClientSession);
    const docs = await q.lean().exec();
    return docs.map(toWindowRecord);
  }

  async findActiveWindowsCoveringTarget(input: {
    readonly assetRef: string;
    readonly siteId: string | null;
    readonly roomId: string | null;
    readonly rackId: string | null;
    readonly evaluatedAtUtc: Date;
  }): Promise<readonly MaintenanceWindowRecord[]> {
    const scopeMatches: Record<string, unknown>[] = [
      { resolvedAssetRefs: input.assetRef },
    ];
    if (input.siteId) {
      scopeMatches.push({ scopeType: 'SITE', scopeIds: input.siteId });
    }
    if (input.roomId) {
      scopeMatches.push({ scopeType: 'ROOM', scopeIds: input.roomId });
    }
    if (input.rackId) {
      scopeMatches.push({ scopeType: 'RACK', scopeIds: input.rackId });
    }

    const docs = await this.windows
      .find({
        status: 'ACTIVE',
        startsAtUtc: { $lte: input.evaluatedAtUtc },
        endsAtUtc: { $gt: input.evaluatedAtUtc },
        $or: scopeMatches,
      })
      .sort({ windowId: 1 })
      .lean()
      .exec();

    return docs.map(toWindowRecord);
  }

  async findPmScheduleById(
    scheduleId: string,
    context?: UnitOfWorkContext,
  ): Promise<PmScheduleRecord | null> {
    let q = this.schedules.findOne({ scheduleId });
    if (context) q = q.session(context as unknown as ClientSession);
    const found = await q.lean().exec();
    return found ? toPmScheduleRecord(found) : null;
  }

  async savePmSchedule(
    schedule: PmScheduleRecord,
    context: UnitOfWorkContext,
  ): Promise<PmScheduleRecord> {
    const session = context as unknown as ClientSession;
    const saved = await this.schedules
      .findOneAndUpdate(
        { scheduleId: schedule.scheduleId },
        {
          $set: {
            title: schedule.title,
            description: schedule.description,
            scopeType: schedule.scopeType,
            scopeIds: [...schedule.scopeIds],
            rrule: schedule.rrule,
            leadTimeMinutes: schedule.leadTimeMinutes,
            durationMinutes: schedule.durationMinutes,
            overlapPolicy: schedule.overlapPolicy,
            windowPolicy: schedule.windowPolicy,
            assetLockPolicy: schedule.assetLockPolicy,
            checklistTemplate: schedule.checklistTemplate.map((item) => ({
              stepId: item.stepId,
              title: item.title,
              runbookRef: item.runbookRef,
            })),
            defaultBusinessOwnerUserId: schedule.defaultBusinessOwnerUserId,
            defaultAssigneeUserId: schedule.defaultAssigneeUserId,
            assigneeRole: schedule.assigneeRole,
            priorityId: schedule.priorityId,
            status: schedule.status,
            nextRunAtUtc: schedule.nextRunAtUtc,
            updatedAtUtc: schedule.updatedAtUtc,
          },
          $setOnInsert: {
            scheduleId: schedule.scheduleId,
            createdBy: schedule.createdBy,
            createdAtUtc: schedule.createdAtUtc,
          },
          $inc: { auditSequence: 1 },
        },
        { upsert: true, returnDocument: 'after', session },
      )
      .lean()
      .exec();
    if (!saved) {
      throw new Error(`Failed to persist PM schedule "${schedule.scheduleId}"`);
    }
    return toPmScheduleRecord(saved);
  }

  async listPmSchedules(filter: ListPmSchedulesFilter) {
    const query: Record<string, unknown> = {};
    if (filter.afterScheduleId) {
      query.scheduleId = { $gt: filter.afterScheduleId };
    }
    if (filter.status) query.status = filter.status;
    const docs = await this.schedules
      .find(query)
      .sort({ scheduleId: 1 })
      .limit(filter.pageSize + 1)
      .lean()
      .exec();
    const hasMore = docs.length > filter.pageSize;
    const pageDocs = hasMore ? docs.slice(0, filter.pageSize) : docs;
    return {
      items: pageDocs.map(toPmScheduleRecord),
      nextCursor: hasMore ? pageDocs[pageDocs.length - 1].scheduleId : null,
    };
  }

  async findOccurrenceByKey(
    scheduleId: string,
    occurrenceKey: string,
    context?: UnitOfWorkContext,
  ): Promise<PmOccurrenceRecord | null> {
    let q = this.occurrences.findOne({ scheduleId, occurrenceKey });
    if (context) q = q.session(context as unknown as ClientSession);
    const found = await q.lean().exec();
    return found ? toOccurrenceRecord(found) : null;
  }

  async findLatestOccurrenceForSchedule(
    scheduleId: string,
    context?: UnitOfWorkContext,
  ): Promise<PmOccurrenceRecord | null> {
    let q = this.occurrences
      .findOne({ scheduleId })
      .sort({ scheduledStartAtUtc: -1 });
    if (context) q = q.session(context as unknown as ClientSession);
    const found = await q.lean().exec();
    return found ? toOccurrenceRecord(found) : null;
  }

  async saveOccurrence(
    occurrence: PmOccurrenceRecord,
    context: UnitOfWorkContext,
  ): Promise<PmOccurrenceRecord> {
    const session = context as unknown as ClientSession;
    const saved = await this.occurrences
      .findOneAndUpdate(
        { occurrenceId: occurrence.occurrenceId },
        {
          $set: {
            scheduledStartAtUtc: occurrence.scheduledStartAtUtc,
            scheduledEndAtUtc: occurrence.scheduledEndAtUtc,
            dueAtUtc: occurrence.dueAtUtc,
            status: occurrence.status,
            ticketId: occurrence.ticketId,
            activityId: occurrence.activityId,
            windowId: occurrence.windowId,
            proposalId: occurrence.proposalId,
            conflictFindings: occurrence.conflictFindings.map((f) => ({
              code: f.code,
              severity: f.severity,
              message: f.message,
              downstreamAssetRef: f.downstreamAssetRef,
              conflictingIds: [...f.conflictingIds],
              affectedAssetRefs: [...f.affectedAssetRefs],
            })),
            updatedAtUtc: occurrence.updatedAtUtc,
          },
          $setOnInsert: {
            occurrenceId: occurrence.occurrenceId,
            scheduleId: occurrence.scheduleId,
            occurrenceKey: occurrence.occurrenceKey,
          },
          $inc: { auditSequence: 1 },
        },
        { upsert: true, returnDocument: 'after', session },
      )
      .lean()
      .exec();
    if (!saved) {
      throw new Error(
        `Failed to persist PM occurrence "${occurrence.occurrenceId}"`,
      );
    }
    return toOccurrenceRecord(saved);
  }

  async listOccurrences(filter: ListPmOccurrencesFilter) {
    const query: Record<string, unknown> = { scheduleId: filter.scheduleId };
    if (filter.afterOccurrenceId) {
      query.occurrenceId = { $gt: filter.afterOccurrenceId };
    }
    if (filter.status) query.status = filter.status;
    const docs = await this.occurrences
      .find(query)
      .sort({ occurrenceId: 1 })
      .limit(filter.pageSize + 1)
      .lean()
      .exec();
    const hasMore = docs.length > filter.pageSize;
    const pageDocs = hasMore ? docs.slice(0, filter.pageSize) : docs;
    return {
      items: pageDocs.map(toOccurrenceRecord),
      nextCursor: hasMore ? pageDocs[pageDocs.length - 1].occurrenceId : null,
    };
  }

  async listUpcomingOccurrences(
    fromUtc: Date,
    toUtc: Date,
  ): Promise<readonly PmOccurrenceRecord[]> {
    const docs = await this.occurrences
      .find({
        status: { $in: ['SCHEDULED', 'MATERIALIZED'] },
        scheduledStartAtUtc: { $gte: fromUtc, $lte: toUtc },
      })
      .sort({ scheduledStartAtUtc: 1 })
      .limit(100)
      .lean()
      .exec();
    return docs.map(toOccurrenceRecord);
  }

  async findProposalById(
    proposalId: string,
    context?: UnitOfWorkContext,
  ): Promise<ScheduleProposalRecord | null> {
    let q = this.proposals.findOne({ proposalId });
    if (context) q = q.session(context as unknown as ClientSession);
    const found = await q.lean().exec();
    return found ? toProposalRecord(found) : null;
  }

  async saveProposal(
    proposal: ScheduleProposalRecord,
    context: UnitOfWorkContext,
  ): Promise<ScheduleProposalRecord> {
    const session = context as unknown as ClientSession;
    const saved = await this.proposals
      .findOneAndUpdate(
        { proposalId: proposal.proposalId },
        {
          $set: {
            triggerSource: proposal.triggerSource,
            urgency: proposal.urgency,
            status: proposal.status,
            synthesisMode: proposal.synthesisMode,
            fallbackReasonCode: proposal.fallbackReasonCode,
            targetAssetRefs: [...proposal.targetAssetRefs],
            incidentId: proposal.incidentId,
            ticketId: proposal.ticketId,
            pmOccurrenceId: proposal.pmOccurrenceId,
            candidateSlots: proposal.candidateSlots.map((slot) => ({
              slotIndex: slot.slotIndex,
              startsAtUtc: slot.startsAtUtc,
              endsAtUtc: slot.endsAtUtc,
              score: slot.score,
              blastRadiusCount: slot.blastRadiusCount,
              softWarnings: slot.softWarnings.map((w) => ({
                code: w.code,
                severity: w.severity,
                message: w.message,
                downstreamAssetRef: w.downstreamAssetRef,
                conflictingIds: [...w.conflictingIds],
                affectedAssetRefs: [...w.affectedAssetRefs],
              })),
              batchConsolidatedIds: [...slot.batchConsolidatedIds],
            })),
            selectedSlotIndex: proposal.selectedSlotIndex,
            rationale: proposal.rationale,
            checklistDraft: proposal.checklistDraft.map((c) => ({
              stepId: c.stepId,
              title: c.title,
              runbookRef: c.runbookRef,
            })),
            citations: proposal.citations.map((c) => ({
              sourceId: c.sourceId,
              title: c.title,
              excerpt: c.excerpt,
            })),
            abstainReason: proposal.abstainReason,
            approvedWindowId: proposal.approvedWindowId,
            approvedBy: proposal.approvedBy,
            rejectedReason: proposal.rejectedReason,
            expiresAtUtc: proposal.expiresAtUtc,
            updatedAtUtc: proposal.updatedAtUtc,
          },
          $setOnInsert: {
            proposalId: proposal.proposalId,
            createdAtUtc: proposal.createdAtUtc,
          },
          $inc: { auditSequence: 1 },
        },
        { upsert: true, returnDocument: 'after', session },
      )
      .lean()
      .exec();
    if (!saved) {
      throw new Error(`Failed to persist proposal "${proposal.proposalId}"`);
    }
    return toProposalRecord(saved);
  }

  async listProposals(filter: ListScheduleProposalsFilter) {
    const query: Record<string, unknown> = {};
    if (filter.afterProposalId) {
      query.proposalId = { $gt: filter.afterProposalId };
    }
    if (filter.status) query.status = filter.status;
    if (filter.triggerSource) query.triggerSource = filter.triggerSource;
    if (filter.incidentId) query.incidentId = filter.incidentId;

    const docs = await this.proposals
      .find(query)
      .sort({ proposalId: 1 })
      .limit(filter.pageSize + 1)
      .lean()
      .exec();
    const hasMore = docs.length > filter.pageSize;
    const pageDocs = hasMore ? docs.slice(0, filter.pageSize) : docs;
    return {
      items: pageDocs.map(toProposalRecord),
      nextCursor: hasMore ? pageDocs[pageDocs.length - 1].proposalId : null,
    };
  }

  async findIdempotency(
    key: string,
    operation: string,
    context?: UnitOfWorkContext,
  ): Promise<SchedulingIdempotencyRecord | null> {
    let q = this.idempotency.findOne({ key, operation });
    if (context) q = q.session(context as unknown as ClientSession);
    const found = await q.lean().exec();
    if (!found) return null;
    return {
      key: found.key,
      operation: found.operation,
      payloadHash: found.payloadHash,
      responsePayload: found.responsePayload,
    };
  }

  async saveIdempotency(
    record: SchedulingIdempotencyRecord,
    context: UnitOfWorkContext,
  ): Promise<void> {
    const session = context as unknown as ClientSession;
    await this.idempotency.create(
      [
        {
          key: record.key,
          operation: record.operation,
          payloadHash: record.payloadHash,
          responsePayload: { ...record.responsePayload },
          createdAt: new Date(),
        },
      ],
      { session },
    );
  }
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function toNullableDate(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value : new Date(value);
}

function toPolicyRecord(doc: SchedulingPolicyEntry): SchedulingPolicyRecord {
  return {
    policyId: doc.policyId,
    timezone: doc.timezone,
    preferredHours: (doc.preferredHours ?? []).map(
      (h): PreferredHourWindow => ({
        dayOfWeek: Number(h.dayOfWeek ?? 0),
        startHhmm: typeof h.startHhmm === 'string' ? h.startHhmm : '02:00',
        endHhmm: typeof h.endHhmm === 'string' ? h.endHhmm : '05:00',
      }),
    ),
    maxConcurrentWindowsPerRack: doc.maxConcurrentWindowsPerRack ?? 2,
    defaultLeadTimeMinutes: doc.defaultLeadTimeMinutes ?? 1440,
    proactiveScanMode: (doc.proactiveScanMode ??
      'MANUAL_ONLY') as ProactiveScanMode,
    proactiveScanCron: doc.proactiveScanCron ?? null,
    updatedBy: doc.updatedBy ?? null,
    updatedAtUtc: toDate(doc.updatedAtUtc),
    auditSequence: doc.auditSequence ?? 1,
  };
}

function toFreezeRecord(doc: SchedulingChangeFreezeEntry): ChangeFreezeRecord {
  return {
    freezeId: doc.freezeId,
    title: doc.title,
    reason: doc.reason,
    scopeType: doc.scopeType as SchedulingScopeType,
    scopeIds: doc.scopeIds ?? [],
    startsAtUtc: toDate(doc.startsAtUtc),
    endsAtUtc: toDate(doc.endsAtUtc),
    status: doc.status as ChangeFreezeStatus,
    createdBy: doc.createdBy,
    cancelledBy: doc.cancelledBy ?? null,
    cancelReason: doc.cancelReason ?? null,
    createdAtUtc: toDate(doc.createdAtUtc),
    updatedAtUtc: toDate(doc.updatedAtUtc),
    auditSequence: doc.auditSequence ?? 1,
  };
}

function toWindowRecord(
  doc: SchedulingMaintenanceWindowEntry,
): MaintenanceWindowRecord {
  return {
    windowId: doc.windowId,
    title: doc.title,
    reason: doc.reason,
    scopeType: doc.scopeType as SchedulingScopeType,
    scopeIds: doc.scopeIds ?? [],
    resolvedAssetRefs: doc.resolvedAssetRefs ?? [],
    startsAtUtc: toDate(doc.startsAtUtc),
    endsAtUtc: toDate(doc.endsAtUtc),
    status: doc.status as MaintenanceWindowStatus,
    source: doc.source as MaintenanceWindowSource,
    sourceRefId: doc.sourceRefId ?? null,
    ticketId: doc.ticketId ?? null,
    incidentId: doc.incidentId ?? null,
    guardrailDecision: doc.guardrailDecision as GuardrailDecision,
    overrideReason: doc.overrideReason ?? null,
    suppressedAlertCount: doc.suppressedAlertCount ?? 0,
    reconciledAlertCount: doc.reconciledAlertCount ?? 0,
    reconciledAtUtc: toNullableDate(doc.reconciledAtUtc),
    createdBy: doc.createdBy,
    createdAtUtc: toDate(doc.createdAtUtc),
    updatedAtUtc: toDate(doc.updatedAtUtc),
    auditSequence: doc.auditSequence ?? 1,
  };
}

function toChecklistItem(
  raw: Record<string, unknown>,
): PmChecklistTemplateItem {
  return {
    stepId: typeof raw.stepId === 'string' ? raw.stepId : null,
    title: typeof raw.title === 'string' ? raw.title : '',
    runbookRef: typeof raw.runbookRef === 'string' ? raw.runbookRef : null,
  };
}

function toFinding(raw: Record<string, unknown>): GuardrailFinding {
  return {
    code: String(raw.code) as GuardrailFindingCode,
    severity: String(raw.severity) as GuardrailSeverity,
    message: typeof raw.message === 'string' ? raw.message : '',
    downstreamAssetRef:
      typeof raw.downstreamAssetRef === 'string'
        ? raw.downstreamAssetRef
        : null,
    conflictingIds: Array.isArray(raw.conflictingIds)
      ? raw.conflictingIds.map(String)
      : [],
    affectedAssetRefs: Array.isArray(raw.affectedAssetRefs)
      ? raw.affectedAssetRefs.map(String)
      : [],
  };
}

function toPmScheduleRecord(doc: SchedulingPmScheduleEntry): PmScheduleRecord {
  return {
    scheduleId: doc.scheduleId,
    title: doc.title,
    description: doc.description ?? null,
    scopeType: doc.scopeType as SchedulingScopeType,
    scopeIds: doc.scopeIds ?? [],
    rrule: doc.rrule,
    leadTimeMinutes: doc.leadTimeMinutes,
    durationMinutes: doc.durationMinutes,
    overlapPolicy: doc.overlapPolicy as PmOverlapPolicy,
    windowPolicy: doc.windowPolicy as WindowPolicy,
    assetLockPolicy: doc.assetLockPolicy as AssetLockPolicy,
    checklistTemplate: (doc.checklistTemplate ?? []).map(toChecklistItem),
    defaultBusinessOwnerUserId: doc.defaultBusinessOwnerUserId,
    defaultAssigneeUserId: doc.defaultAssigneeUserId,
    assigneeRole: doc.assigneeRole ?? null,
    priorityId: doc.priorityId,
    status: doc.status as PmScheduleStatus,
    nextRunAtUtc: toNullableDate(doc.nextRunAtUtc),
    createdBy: doc.createdBy,
    createdAtUtc: toDate(doc.createdAtUtc),
    updatedAtUtc: toDate(doc.updatedAtUtc),
    auditSequence: doc.auditSequence ?? 1,
  };
}

function toOccurrenceRecord(
  doc: SchedulingPmOccurrenceEntry,
): PmOccurrenceRecord {
  return {
    occurrenceId: doc.occurrenceId,
    scheduleId: doc.scheduleId,
    occurrenceKey: doc.occurrenceKey,
    scheduledStartAtUtc: toDate(doc.scheduledStartAtUtc),
    scheduledEndAtUtc: toDate(doc.scheduledEndAtUtc),
    dueAtUtc: toDate(doc.dueAtUtc),
    status: doc.status as PmOccurrenceStatus,
    ticketId: doc.ticketId ?? null,
    activityId: doc.activityId ?? null,
    windowId: doc.windowId ?? null,
    proposalId: doc.proposalId ?? null,
    conflictFindings: (doc.conflictFindings ?? []).map(toFinding),
    updatedAtUtc: toDate(doc.updatedAtUtc),
    auditSequence: doc.auditSequence ?? 1,
  };
}

function toProposalRecord(
  doc: SchedulingProposalEntry,
): ScheduleProposalRecord {
  return {
    proposalId: doc.proposalId,
    triggerSource: doc.triggerSource as ProposalTriggerSource,
    urgency: doc.urgency as ProposalUrgency,
    status: doc.status as ProposalStatus,
    synthesisMode: doc.synthesisMode as SynthesisMode,
    fallbackReasonCode:
      (doc.fallbackReasonCode as FallbackReasonCode | null | undefined) ?? null,
    targetAssetRefs: doc.targetAssetRefs ?? [],
    incidentId: doc.incidentId ?? null,
    ticketId: doc.ticketId ?? null,
    pmOccurrenceId: doc.pmOccurrenceId ?? null,
    candidateSlots: (doc.candidateSlots ?? []).map((s): CandidateSlot => ({
      slotIndex: Number(s.slotIndex ?? 0),
      startsAtUtc: toDate(s.startsAtUtc as Date | string),
      endsAtUtc: toDate(s.endsAtUtc as Date | string),
      score: Number(s.score ?? 0),
      blastRadiusCount: Number(s.blastRadiusCount ?? 0),
      softWarnings: Array.isArray(s.softWarnings)
        ? (s.softWarnings as Record<string, unknown>[]).map(toFinding)
        : [],
      batchConsolidatedIds: Array.isArray(s.batchConsolidatedIds)
        ? s.batchConsolidatedIds.map(String)
        : [],
    })),
    selectedSlotIndex: doc.selectedSlotIndex ?? null,
    rationale: doc.rationale ?? null,
    checklistDraft: (doc.checklistDraft ?? []).map(toChecklistItem),
    citations: (doc.citations ?? []).map((c): ProposalCitation => ({
      sourceId: typeof c.sourceId === 'string' ? c.sourceId : '',
      title: typeof c.title === 'string' ? c.title : '',
      excerpt: typeof c.excerpt === 'string' ? c.excerpt : null,
    })),
    abstainReason: doc.abstainReason ?? null,
    approvedWindowId: doc.approvedWindowId ?? null,
    approvedBy: doc.approvedBy ?? null,
    rejectedReason: doc.rejectedReason ?? null,
    expiresAtUtc: toNullableDate(doc.expiresAtUtc),
    createdAtUtc: toDate(doc.createdAtUtc),
    updatedAtUtc: toDate(doc.updatedAtUtc),
    auditSequence: doc.auditSequence ?? 1,
  };
}

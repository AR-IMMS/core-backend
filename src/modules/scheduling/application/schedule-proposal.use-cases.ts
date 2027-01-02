import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import {
  ASSET_GRAPH_QUERIES_PORT,
  type AssetGraphQueriesPort,
} from '@modules/asset-topology';
import {
  MAINTENANCE_ACTIVITY_COMMANDS_PORT,
  type MaintenanceActivityCommandsPort,
} from '@modules/maintenance';
import {
  MONITORING_ALERT_QUERIES_PORT,
  type MonitoringAlertQueriesPort,
} from '@modules/monitoring';
import { TICKET_COMMANDS_PORT, type TicketCommandsPort } from '@modules/ticket';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
  OUTBOX_WRITER_PORT,
  UNIT_OF_WORK_PORT,
  type AuditFactChangeV2,
  type AuditFactV2,
  type OutboxWriterPort,
  type UnitOfWorkPort,
} from '@platform/events';
import {
  REALTIME_EVENT_PUBLISHER_PORT,
  type PlatformRealtimePublisherPort,
} from '@platform/realtime';
import {
  SCHEDULING_EVENT_VERSION,
  SCHEDULING_PROPOSAL_APPROVED_EVENT_TYPE,
  type SchedulingDispatchFreezeV1,
  type SchedulingDispatchWindowV1,
  type SchedulingProposalApprovedFact,
  type SchedulingProposalDispatchV1,
  type SchedulingScanDispatchV1,
} from '../contracts';
import { expandScopeToAssetRefs } from '../domain/conflict-evaluator';
import {
  applyProposalCallback,
  approveScheduleProposal,
  createProposalFromScanCallback,
  rejectScheduleProposal,
  type ScheduleProposalRecord,
} from '../domain/schedule-proposal';
import {
  DEFAULT_SCHEDULING_POLICY_ID,
  createDefaultSchedulingPolicy,
} from '../domain/scheduling-policy';
import {
  SchedulingIdempotencyConflictError,
  SchedulingNotFoundError,
  SchedulingStateConflictError,
  SchedulingValidationError,
} from '../domain/scheduling.errors';
import type {
  CandidateSlot,
  FallbackReasonCode,
  GuardrailFinding,
  GuardrailOverrideInput,
  ProposalCallbackMode,
  ProposalStatus,
  ProposalTriggerSource,
  ProposalUrgency,
  SynthesisMode,
} from '../domain/scheduling.types';
import { MaintenanceWindowUseCases } from './maintenance-window.use-cases';
import type { SchedulingAgentDispatchPort } from './scheduling-agent-dispatch.port';
import { serializeScheduleProposal } from './scheduling-serializer';
import type { SchedulingStorePort } from './scheduling-store.port';
import type { SchedulingWorkflowSignalPort } from './scheduling-workflow-signal.port';
import {
  SCHEDULING_AGENT_DISPATCH_PORT,
  SCHEDULING_CLOCK,
  SCHEDULING_DC_TIMEZONE_TOKEN,
  SCHEDULING_ID_GENERATOR,
  SCHEDULING_STORE,
  SCHEDULING_WORKFLOW_SIGNAL_PORT,
  type SchedulingActor,
} from './scheduling.tokens';

@Injectable()
export class ScheduleProposalUseCases {
  private readonly logger = new Logger(ScheduleProposalUseCases.name);

  constructor(
    @Inject(SCHEDULING_STORE) private readonly store: SchedulingStorePort,
    @Inject(ASSET_GRAPH_QUERIES_PORT)
    private readonly assetGraph: AssetGraphQueriesPort,
    @Inject(MONITORING_ALERT_QUERIES_PORT)
    private readonly alertQueries: MonitoringAlertQueriesPort,
    @Inject(MAINTENANCE_ACTIVITY_COMMANDS_PORT)
    private readonly maintenanceCommands: MaintenanceActivityCommandsPort,
    private readonly windows: MaintenanceWindowUseCases,
    @Inject(SCHEDULING_AGENT_DISPATCH_PORT)
    private readonly dispatcher: SchedulingAgentDispatchPort,
    @Inject(UNIT_OF_WORK_PORT) private readonly unitOfWork: UnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT) private readonly outbox: OutboxWriterPort,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(SCHEDULING_DC_TIMEZONE_TOKEN)
    private readonly dcTimezone: string = 'Asia/Ho_Chi_Minh',
    @Inject(SCHEDULING_CLOCK)
    private readonly now: () => Date = () => new Date(),
    @Inject(SCHEDULING_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
    @Optional()
    @Inject(TICKET_COMMANDS_PORT)
    private readonly ticketCommands?: TicketCommandsPort,
    @Optional()
    @Inject(SCHEDULING_WORKFLOW_SIGNAL_PORT)
    private readonly workflowSignal?: SchedulingWorkflowSignalPort,
    @Optional()
    @Inject(REALTIME_EVENT_PUBLISHER_PORT)
    private readonly realtime?: PlatformRealtimePublisherPort,
  ) {}

  async getById(proposalId: string) {
    const found = await this.store.findProposalById(proposalId);
    if (!found) {
      throw new SchedulingNotFoundError('ScheduleProposal', proposalId);
    }
    return serializeScheduleProposal(found);
  }

  async list(filter: {
    readonly afterProposalId?: string;
    readonly pageSize: number;
    readonly status?: ProposalStatus;
    readonly triggerSource?: ProposalTriggerSource;
    readonly incidentId?: string;
  }) {
    const page = await this.store.listProposals(filter);
    return {
      items: page.items.map(serializeScheduleProposal),
      nextCursor: page.nextCursor,
    };
  }

  async requestProposal(
    input: {
      readonly target_asset_refs: readonly string[];
      readonly duration_minutes: number;
      readonly search_from_utc: string;
      readonly search_to_utc: string;
      readonly urgency: ProposalUrgency;
      readonly incident_id?: string | null;
      readonly ticket_id?: number | null;
      readonly trigger_source?: ProposalTriggerSource;
      readonly pm_occurrence_id?: string | null;
    },
    actor: SchedulingActor,
    idempotencyKey?: string,
  ) {
    const payloadHash = createHash('sha256')
      .update(JSON.stringify(input))
      .digest('hex');

    if (idempotencyKey) {
      const cached = await this.store.findIdempotency(
        idempotencyKey,
        'proposal.request',
      );
      if (cached) {
        if (cached.payloadHash !== payloadHash) {
          throw new SchedulingIdempotencyConflictError(idempotencyKey);
        }
        return cached.responsePayload;
      }
    }

    const searchFromUtc = new Date(input.search_from_utc);
    const searchToUtc = new Date(input.search_to_utc);
    if (searchToUtc.getTime() <= searchFromUtc.getTime()) {
      throw new SchedulingValidationError(
        'search_to_utc must be after search_from_utc',
      );
    }

    const ttlMinutes =
      this.config.get<number>('SCHEDULING_PROPOSAL_TTL_MINUTES') ?? 1440;
    const currentNow = this.now();
    const expiresAtUtc = new Date(currentNow.getTime() + ttlMinutes * 60_000);

    const saved = await this.unitOfWork.run(async (context) => {
      const record: ScheduleProposalRecord = {
        proposalId: `prp-${this.generateId()}`,
        triggerSource: input.trigger_source ?? 'ON_DEMAND',
        urgency: input.urgency,
        status: 'GENERATING',
        synthesisMode: 'DETERMINISTIC_FALLBACK',
        fallbackReasonCode: null,
        targetAssetRefs: [...new Set(input.target_asset_refs)],
        incidentId: input.incident_id ?? null,
        ticketId: input.ticket_id ?? null,
        pmOccurrenceId: input.pm_occurrence_id ?? null,
        candidateSlots: [],
        selectedSlotIndex: null,
        rationale: null,
        checklistDraft: [],
        citations: [],
        abstainReason: null,
        approvedWindowId: null,
        approvedBy: null,
        rejectedReason: null,
        expiresAtUtc,
        createdAtUtc: currentNow,
        updatedAtUtc: currentNow,
        auditSequence: 1,
      };
      const persisted = await this.store.saveProposal(record, context);
      const serialized = serializeScheduleProposal(persisted);

      await this.appendAudit(
        persisted.proposalId,
        persisted.auditSequence,
        actor,
        'SCHEDULING_PROPOSAL_REQUESTED',
        [{ field: 'urgency', after: persisted.urgency }],
        currentNow,
        context,
      );

      if (idempotencyKey) {
        await this.store.saveIdempotency(
          {
            key: idempotencyKey,
            operation: 'proposal.request',
            payloadHash,
            responsePayload: serialized,
          },
          context,
        );
      }

      return persisted;
    });

    const dispatchPayload = await this.buildProposalDispatchPayload({
      proposal: saved,
      durationMinutes: input.duration_minutes,
      searchFromUtc,
      searchToUtc,
      actor,
    });

    try {
      await this.dispatcher.dispatchProposal(dispatchPayload);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Scheduling Agent dispatch failed for ${saved.proposalId}: ${reason}`,
      );
      const failed = await this.unitOfWork.run(async (context) => {
        const current = await this.store.findProposalById(
          saved.proposalId,
          context,
        );
        if (!current || current.status !== 'GENERATING') {
          return current ?? saved;
        }
        const next = applyProposalCallback(
          current,
          {
            status: 'FAILED',
            synthesisMode: 'DETERMINISTIC_FALLBACK',
            fallbackReasonCode: null,
            candidateSlots: [],
            rationale: null,
            checklistDraft: [],
            citations: [],
            abstainReason: `Scheduling Agent dispatch failed: ${reason}`.slice(
              0,
              500,
            ),
          },
          this.now(),
        );
        return this.store.saveProposal(next, context);
      });
      const failedPayload = serializeScheduleProposal(failed);
      await this.emitRealtime('scheduling.proposal.failed', failedPayload);
      return failedPayload;
    }

    const savedPayload = serializeScheduleProposal(saved);
    await this.emitRealtime('scheduling.proposal.requested', savedPayload);
    return savedPayload;
  }

  async triggerProactiveScan(
    input: {
      readonly lookback_days?: number;
      readonly horizon_days?: number;
      readonly skipWorkflowFallback?: boolean;
    },
    actor: SchedulingActor,
    idempotencyKey?: string,
  ) {
    const lookbackDays = input.lookback_days ?? 14;
    const horizonDays = input.horizon_days ?? 7;
    const payloadHash = createHash('sha256')
      .update(JSON.stringify({ lookbackDays, horizonDays }))
      .digest('hex');

    if (idempotencyKey) {
      const cached = await this.store.findIdempotency(
        idempotencyKey,
        'proposal.scan',
      );
      if (cached) {
        if (cached.payloadHash !== payloadHash) {
          throw new SchedulingIdempotencyConflictError(idempotencyKey);
        }
        return cached.responsePayload;
      }
    }

    const triggeredAtUtc = this.now();
    const scanId = `scan-${this.generateId()}`;
    const response = {
      scan_id: scanId,
      triggered_at_utc: triggeredAtUtc.toISOString(),
    };

    if (idempotencyKey) {
      await this.unitOfWork.run(async (context) => {
        await this.store.saveIdempotency(
          {
            key: idempotencyKey,
            operation: 'proposal.scan',
            payloadHash,
            responsePayload: response,
          },
          context,
        );
      });
    }

    const searchFromUtc = triggeredAtUtc;
    const searchToUtc = new Date(
      triggeredAtUtc.getTime() + horizonDays * 86_400_000,
    );
    const lookbackFromUtc = new Date(
      triggeredAtUtc.getTime() - lookbackDays * 86_400_000,
    );

    const [
      graphSnapshot,
      activeFreezes,
      overlappingWindows,
      policyDoc,
      alertsPage,
      upcomingOccurrences,
    ] = await Promise.all([
      this.assetGraph.getSnapshot(),
      this.store.findOverlappingActiveFreezes(searchFromUtc, searchToUtc),
      this.store.findOverlappingWindows(searchFromUtc, searchToUtc),
      this.store.findPolicy(DEFAULT_SCHEDULING_POLICY_ID),
      this.alertQueries.listAlerts({
        page_size: 100,
        from_utc: lookbackFromUtc,
        to_utc: triggeredAtUtc,
      }),
      this.store.listUpcomingOccurrences(searchFromUtc, searchToUtc),
    ]);

    const policy =
      policyDoc ??
      createDefaultSchedulingPolicy(this.dcTimezone, triggeredAtUtc);

    const uniqueScheduleIds = [
      ...new Set(upcomingOccurrences.map((o) => o.scheduleId)),
    ];
    const scheduleDocs = await Promise.all(
      uniqueScheduleIds.map((id) => this.store.findPmScheduleById(id)),
    );
    const scheduleById = new Map(
      scheduleDocs
        .filter((s): s is NonNullable<typeof s> => s !== null)
        .map((s) => [s.scheduleId, s]),
    );

    const dispatchPayload: SchedulingScanDispatchV1 = {
      schema_version: '1.0',
      event_time_utc: triggeredAtUtc.toISOString(),
      request_id: actor.context?.request_id ?? this.generateId(),
      trace_id: actor.context?.trace_id ?? null,
      callback_url: `${this.resolveCallbackBaseUrl()}/api/v1/scheduling/proposals/callback`,
      dc_timezone: this.dcTimezone,
      scan_id: scanId,
      lookback_days: lookbackDays,
      horizon_days: horizonDays,
      search_from_utc: searchFromUtc.toISOString(),
      search_to_utc: searchToUtc.toISOString(),
      policy: {
        preferred_hours: policy.preferredHours.map((h) => ({
          day_of_week: h.dayOfWeek,
          start_hhmm: h.startHhmm,
          end_hhmm: h.endHhmm,
        })),
        max_concurrent_windows_per_rack: policy.maxConcurrentWindowsPerRack,
      },
      graph_snapshot: {
        graph_version: graphSnapshot.graph_version,
        nodes: graphSnapshot.nodes.map((n) => ({
          ref: n.ref,
          kind: n.kind,
          name: n.name,
          status: n.status ?? 'ACTIVE',
          asset_type: n.asset_type,
        })),
        edges: graphSnapshot.edges.map((e) => ({
          src_ref: e.src_ref,
          dst_ref: e.dst_ref,
          kind: e.kind,
        })),
      },
      active_change_freezes: activeFreezes.map(
        (f): SchedulingDispatchFreezeV1 => ({
          freeze_id: f.freezeId,
          resolved_asset_refs: expandScopeToAssetRefs(
            f.scopeType,
            f.scopeIds,
            graphSnapshot,
          ),
          starts_at_utc: f.startsAtUtc.toISOString(),
          ends_at_utc: f.endsAtUtc.toISOString(),
        }),
      ),
      existing_windows: overlappingWindows
        .filter((w) => w.status === 'SCHEDULED' || w.status === 'ACTIVE')
        .map((w): SchedulingDispatchWindowV1 => ({
          window_id: w.windowId,
          resolved_asset_refs: [...w.resolvedAssetRefs],
          starts_at_utc: w.startsAtUtc.toISOString(),
          ends_at_utc: w.endsAtUtc.toISOString(),
          status: w.status as 'SCHEDULED' | 'ACTIVE',
        })),
      recurring_alerts: alertsPage.alerts.map((a) => ({
        alert_id: a.alert_id,
        asset_ref: a.asset_ref,
        rack_id: a.rack_id,
        room_id: a.room_id,
        rule_uid: a.rule_uid,
        severity: a.severity,
        occurrence_count: a.occurrence_count,
        last_seen_at_utc: a.last_seen_at_utc,
      })),
      upcoming_occurrences: upcomingOccurrences.map((o) => {
        const sched = scheduleById.get(o.scheduleId);
        return {
          occurrence_id: o.occurrenceId,
          schedule_id: o.scheduleId,
          title: sched?.title ?? o.scheduleId,
          resolved_asset_refs: sched
            ? expandScopeToAssetRefs(
                sched.scopeType,
                sched.scopeIds,
                graphSnapshot,
              )
            : [],
          scheduled_start_at_utc: o.scheduledStartAtUtc.toISOString(),
          scheduled_end_at_utc: o.scheduledEndAtUtc.toISOString(),
          status: o.status,
        };
      }),
    };

    try {
      await this.dispatcher.dispatchScan(dispatchPayload);
    } catch (error) {
      this.logger.warn(
        `Best-effort proactive scan dispatch failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (!input.skipWorkflowFallback) {
        await this.bestEffortSignal(() =>
          this.workflowSignal?.submitProactiveScan({
            scanId,
            lookbackDays,
            horizonDays,
          }),
        );
      }
    }

    return response;
  }

  async submitCallback(
    input: {
      readonly schema_version: '1.0';
      readonly callback_mode?: ProposalCallbackMode;
      readonly proposal_id: string;
      readonly scan_id?: string | null;
      readonly trigger_source?: ProposalTriggerSource | null;
      readonly urgency?: ProposalUrgency | null;
      readonly target_asset_refs?: readonly string[] | null;
      readonly event_time_utc: string;
      readonly ingested_time_utc: string;
      readonly status: 'PROPOSED' | 'ABSTAINED' | 'FAILED';
      readonly synthesis_mode: SynthesisMode;
      readonly fallback_reason_code?: FallbackReasonCode | null;
      readonly candidate_slots: readonly {
        readonly slot_index: number;
        readonly starts_at_utc: string;
        readonly ends_at_utc: string;
        readonly score: number;
        readonly blast_radius_count: number;
        readonly soft_warnings: readonly {
          readonly code: GuardrailFinding['code'];
          readonly severity: GuardrailFinding['severity'];
          readonly message: string;
          readonly downstream_asset_ref: string | null;
          readonly conflicting_ids: readonly string[];
          readonly affected_asset_refs: readonly string[];
        }[];
        readonly batch_consolidated_ids: readonly string[];
      }[];
      readonly rationale?: string | null;
      readonly checklist_draft: readonly {
        readonly step_id?: string | null;
        readonly title: string;
        readonly runbook_ref?: string | null;
      }[];
      readonly citations: readonly {
        readonly source_id: string;
        readonly title: string;
        readonly excerpt?: string | null;
      }[];
      readonly abstain_reason?: string | null;
    },
    idempotencyKey?: string,
  ) {
    const payloadHash = createHash('sha256')
      .update(JSON.stringify(input))
      .digest('hex');

    if (idempotencyKey) {
      const cached = await this.store.findIdempotency(
        idempotencyKey,
        'proposal.callback',
      );
      if (cached) {
        if (cached.payloadHash !== payloadHash) {
          throw new SchedulingIdempotencyConflictError(idempotencyKey);
        }
        return cached.responsePayload;
      }
    }

    const callbackResult = await this.unitOfWork.run(async (context) => {
      const existing = await this.store.findProposalById(
        input.proposal_id,
        context,
      );
      const currentNow = this.now();
      const callbackMode: ProposalCallbackMode =
        input.callback_mode ?? 'UPDATE_EXISTING';
      const slots: CandidateSlot[] = input.candidate_slots.map((s) => ({
        slotIndex: s.slot_index,
        startsAtUtc: new Date(s.starts_at_utc),
        endsAtUtc: new Date(s.ends_at_utc),
        score: s.score,
        blastRadiusCount: s.blast_radius_count,
        softWarnings: s.soft_warnings.map((w) => ({
          code: w.code,
          severity: w.severity,
          message: w.message,
          downstreamAssetRef: w.downstream_asset_ref,
          conflictingIds: w.conflicting_ids,
          affectedAssetRefs: w.affected_asset_refs,
        })),
        batchConsolidatedIds: s.batch_consolidated_ids,
      }));

      const checklistDraft = input.checklist_draft.map((c, idx) => ({
        stepId: c.step_id ?? `step-${idx + 1}`,
        title: c.title,
        runbookRef: c.runbook_ref ?? null,
      }));
      const citations = input.citations.map((c) => ({
        sourceId: c.source_id,
        title: c.title,
        excerpt: c.excerpt ?? null,
      }));

      let updated: ScheduleProposalRecord;
      if (callbackMode === 'CREATE_FROM_SCAN') {
        if (existing) {
          throw new SchedulingStateConflictError(
            `ScheduleProposal ${input.proposal_id} already exists`,
          );
        }
        const ttlMinutes =
          this.config.get<number>('SCHEDULING_PROPOSAL_TTL_MINUTES') ?? 1440;
        const expiresAtUtc = new Date(
          currentNow.getTime() + ttlMinutes * 60_000,
        );
        updated = createProposalFromScanCallback({
          proposalId: input.proposal_id,
          triggerSource: input.trigger_source ?? 'PROACTIVE_SCAN',
          urgency: input.urgency ?? 'ROUTINE',
          targetAssetRefs: input.target_asset_refs ?? [],
          status: input.status,
          synthesisMode: input.synthesis_mode,
          fallbackReasonCode: input.fallback_reason_code ?? null,
          candidateSlots: slots,
          rationale: input.rationale ?? null,
          checklistDraft,
          citations,
          abstainReason: input.abstain_reason ?? null,
          expiresAtUtc,
          now: currentNow,
        });
      } else {
        if (!existing) {
          throw new SchedulingNotFoundError(
            'ScheduleProposal',
            input.proposal_id,
          );
        }
        updated = applyProposalCallback(
          existing,
          {
            status: input.status,
            synthesisMode: input.synthesis_mode,
            fallbackReasonCode: input.fallback_reason_code ?? null,
            candidateSlots: slots,
            rationale: input.rationale ?? null,
            checklistDraft,
            citations,
            abstainReason: input.abstain_reason ?? null,
          },
          currentNow,
        );
      }

      const saved = await this.store.saveProposal(updated, context);
      const serialized = serializeScheduleProposal(saved);

      if (callbackMode === 'CREATE_FROM_SCAN') {
        await this.appendAudit(
          saved.proposalId,
          saved.auditSequence,
          { type: 'system', id: 'scheduling:proactive-scan' },
          'SCHEDULING_PROPOSAL_CREATED_FROM_SCAN',
          [
            { field: 'scan_id', after: input.scan_id ?? null },
            { field: 'status', after: saved.status },
          ],
          currentNow,
          context,
        );
      }

      if (idempotencyKey) {
        await this.store.saveIdempotency(
          {
            key: idempotencyKey,
            operation: 'proposal.callback',
            payloadHash,
            responsePayload: serialized,
          },
          context,
        );
      }

      return serialized;
    });
    const cbEventType =
      callbackResult.status === 'PROPOSED'
        ? 'scheduling.proposal.proposed'
        : callbackResult.status === 'ABSTAINED'
          ? 'scheduling.proposal.abstained'
          : 'scheduling.proposal.failed';
    await this.emitRealtime(cbEventType, callbackResult);
    return callbackResult;
  }

  async approve(
    proposalId: string,
    input: {
      readonly selected_slot_index: number;
      readonly adjusted_starts_at_utc?: string | null;
      readonly adjusted_ends_at_utc?: string | null;
      readonly override?: GuardrailOverrideInput | null;
    },
    actor: SchedulingActor,
    idempotencyKey?: string,
  ) {
    const payloadHash = createHash('sha256')
      .update(JSON.stringify({ proposalId, ...input }))
      .digest('hex');

    if (idempotencyKey) {
      const cached = await this.store.findIdempotency(
        idempotencyKey,
        'proposal.approve',
      );
      if (cached) {
        if (cached.payloadHash !== payloadHash) {
          throw new SchedulingIdempotencyConflictError(idempotencyKey);
        }
        return cached.responsePayload;
      }
    }

    const proposal = await this.store.findProposalById(proposalId);
    if (!proposal) {
      throw new SchedulingNotFoundError('ScheduleProposal', proposalId);
    }
    if (proposal.status !== 'PROPOSED') {
      throw new SchedulingStateConflictError(
        `Cannot approve ScheduleProposal in status ${proposal.status}`,
      );
    }
    if (
      proposal.expiresAtUtc &&
      this.now().getTime() > proposal.expiresAtUtc.getTime()
    ) {
      throw new SchedulingStateConflictError(
        'Cannot approve an expired ScheduleProposal',
      );
    }

    const slot = proposal.candidateSlots.find(
      (s) => s.slotIndex === input.selected_slot_index,
    );
    if (!slot) {
      throw new SchedulingValidationError(
        `Candidate slot index ${input.selected_slot_index} does not exist`,
      );
    }

    const startsAtUtc =
      input.adjusted_starts_at_utc ?? slot.startsAtUtc.toISOString();
    const endsAtUtc =
      input.adjusted_ends_at_utc ?? slot.endsAtUtc.toISOString();

    const scopeIds = proposal.targetAssetRefs.map((ref) =>
      ref.startsWith('asset:') ? ref.slice('asset:'.length) : ref,
    );

    const createdWindow = await this.windows.create(
      {
        title: `Scheduled Maintenance (Proposal ${proposal.proposalId})`,
        reason:
          proposal.rationale ?? `Approved proposal ${proposal.proposalId}`,
        scope_type: 'ASSET',
        scope_ids: scopeIds,
        starts_at_utc: startsAtUtc,
        ends_at_utc: endsAtUtc,
        ticket_id: proposal.ticketId,
        incident_id: proposal.incidentId,
        override: input.override ?? null,
        source: 'PROPOSAL',
        source_ref_id: proposal.proposalId,
      },
      actor,
      idempotencyKey ? `${idempotencyKey}:window` : undefined,
    );

    const windowId = String(createdWindow.window_id);
    let activityId: string | null = null;
    if (proposal.ticketId !== null) {
      const activity = await this.maintenanceCommands.createScheduledActivity(
        {
          ticket_id: proposal.ticketId,
          incident_id: proposal.incidentId,
          title: `Scheduled Maintenance (${proposal.proposalId})`,
          description: proposal.rationale,
          asset_ids: scopeIds,
          requires_asset_lock: false,
          steps: proposal.checklistDraft.map((s) => ({
            step_id: s.stepId ?? undefined,
            title: s.title,
            runbook_ref: s.runbookRef,
          })),
          maintenance_window_id: windowId,
          scheduled_start_at_utc: startsAtUtc,
          scheduled_end_at_utc: endsAtUtc,
          due_at_utc: endsAtUtc,
        },
        actor,
        idempotencyKey ? `${idempotencyKey}:activity` : undefined,
      );
      activityId = activity.activity_id;
    } else if (this.ticketCommands && proposal.checklistDraft.length > 0) {
      // Optional auto-ticket only when Ticket integration is enabled & checklist exists
      this.logger.debug(
        `TicketCommandsPort available for proposal ${proposal.proposalId}, window ${windowId} materialized`,
      );
    }

    const approvedResult = await this.unitOfWork.run(async (context) => {
      const latest = await this.store.findProposalById(proposalId, context);
      if (!latest) {
        throw new SchedulingNotFoundError('ScheduleProposal', proposalId);
      }
      const currentNow = this.now();
      const approved = approveScheduleProposal(
        latest,
        input.selected_slot_index,
        windowId,
        actor.id,
        currentNow,
      );
      const saved = await this.store.saveProposal(approved, context);
      const serialized = serializeScheduleProposal(saved);

      const fact: SchedulingProposalApprovedFact = {
        event_id: this.generateId(),
        event_type: SCHEDULING_PROPOSAL_APPROVED_EVENT_TYPE,
        event_version: SCHEDULING_EVENT_VERSION,
        producer: 'scheduling',
        occurred_at: currentNow.toISOString(),
        resource: {
          type: 'scheduling.proposal',
          id: saved.proposalId,
          sequence: saved.auditSequence,
        },
        payload: {
          proposal_id: saved.proposalId,
          window_id: windowId,
          activity_id: activityId,
          actor_id: actor.id,
        },
        context: actor.context ?? {},
      };
      await this.outbox.append(fact, context);

      await this.appendAudit(
        saved.proposalId,
        saved.auditSequence,
        actor,
        'SCHEDULING_PROPOSAL_APPROVED',
        [
          { field: 'status', before: latest.status, after: saved.status },
          { field: 'approved_window_id', after: windowId },
        ],
        currentNow,
        context,
      );

      if (idempotencyKey) {
        await this.store.saveIdempotency(
          {
            key: idempotencyKey,
            operation: 'proposal.approve',
            payloadHash,
            responsePayload: serialized,
          },
          context,
        );
      }

      return serialized;
    });
    await this.emitRealtime('scheduling.proposal.approved', approvedResult);
    return approvedResult;
  }

  async reject(
    proposalId: string,
    reason: string,
    actor: SchedulingActor,
    idempotencyKey?: string,
  ) {
    const payloadHash = createHash('sha256')
      .update(JSON.stringify({ proposalId, reason }))
      .digest('hex');

    if (idempotencyKey) {
      const cached = await this.store.findIdempotency(
        idempotencyKey,
        'proposal.reject',
      );
      if (cached) {
        if (cached.payloadHash !== payloadHash) {
          throw new SchedulingIdempotencyConflictError(idempotencyKey);
        }
        return cached.responsePayload;
      }
    }

    const rejectedResult = await this.unitOfWork.run(async (context) => {
      const existing = await this.store.findProposalById(proposalId, context);
      if (!existing) {
        throw new SchedulingNotFoundError('ScheduleProposal', proposalId);
      }
      const currentNow = this.now();
      const updated = rejectScheduleProposal(existing, reason, currentNow);
      const saved = await this.store.saveProposal(updated, context);
      const serialized = serializeScheduleProposal(saved);

      await this.appendAudit(
        saved.proposalId,
        saved.auditSequence,
        actor,
        'SCHEDULING_PROPOSAL_REJECTED',
        [
          { field: 'status', before: existing.status, after: saved.status },
          { field: 'rejected_reason', after: reason },
        ],
        currentNow,
        context,
      );

      if (idempotencyKey) {
        await this.store.saveIdempotency(
          {
            key: idempotencyKey,
            operation: 'proposal.reject',
            payloadHash,
            responsePayload: serialized,
          },
          context,
        );
      }

      return serialized;
    });
    await this.emitRealtime('scheduling.proposal.rejected', rejectedResult);
    return rejectedResult;
  }

  private async emitRealtime(
    type: string,
    proposal: ReturnType<typeof serializeScheduleProposal>,
  ): Promise<void> {
    if (!this.realtime) {
      return;
    }
    try {
      await this.realtime.publish({
        event_id: this.generateId(),
        topic: 'maintenance',
        type,
        occurred_at: this.now().toISOString(),
        entity_id: proposal.proposal_id,
        payload: {
          proposal_id: proposal.proposal_id,
          status: proposal.status,
          trigger_source: proposal.trigger_source,
          urgency: proposal.urgency,
          approved_window_id: proposal.approved_window_id,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Realtime publish failed for ${type} on ${proposal.proposal_id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async buildProposalDispatchPayload(input: {
    readonly proposal: ScheduleProposalRecord;
    readonly durationMinutes: number;
    readonly searchFromUtc: Date;
    readonly searchToUtc: Date;
    readonly actor: SchedulingActor;
  }): Promise<SchedulingProposalDispatchV1> {
    const [graphSnapshot, activeFreezes, overlappingWindows, policyDoc] =
      await Promise.all([
        this.assetGraph.getSnapshot(),
        this.store.findOverlappingActiveFreezes(
          input.searchFromUtc,
          input.searchToUtc,
        ),
        this.store.findOverlappingWindows(
          input.searchFromUtc,
          input.searchToUtc,
        ),
        this.store.findPolicy(DEFAULT_SCHEDULING_POLICY_ID),
      ]);

    const policy =
      policyDoc ??
      createDefaultSchedulingPolicy(
        this.dcTimezone,
        input.proposal.createdAtUtc,
      );

    return {
      schema_version: '1.0',
      event_time_utc: input.proposal.createdAtUtc.toISOString(),
      request_id: input.actor.context?.request_id ?? this.generateId(),
      trace_id: input.actor.context?.trace_id ?? null,
      callback_url: `${this.resolveCallbackBaseUrl()}/api/v1/scheduling/proposals/callback`,
      dc_timezone: this.dcTimezone,
      proposal_id: input.proposal.proposalId,
      trigger_source: input.proposal.triggerSource,
      urgency: input.proposal.urgency,
      target_asset_refs: [...input.proposal.targetAssetRefs],
      duration_minutes: input.durationMinutes,
      search_from_utc: input.searchFromUtc.toISOString(),
      search_to_utc: input.searchToUtc.toISOString(),
      policy: {
        preferred_hours: policy.preferredHours.map((h) => ({
          day_of_week: h.dayOfWeek,
          start_hhmm: h.startHhmm,
          end_hhmm: h.endHhmm,
        })),
        max_concurrent_windows_per_rack: policy.maxConcurrentWindowsPerRack,
      },
      graph_snapshot: {
        graph_version: graphSnapshot.graph_version,
        nodes: graphSnapshot.nodes.map((n) => ({
          ref: n.ref,
          kind: n.kind,
          name: n.name,
          status: n.status ?? 'ACTIVE',
          asset_type: n.asset_type,
        })),
        edges: graphSnapshot.edges.map((e) => ({
          src_ref: e.src_ref,
          dst_ref: e.dst_ref,
          kind: e.kind,
        })),
      },
      active_change_freezes: activeFreezes.map((f) => ({
        freeze_id: f.freezeId,
        resolved_asset_refs: expandScopeToAssetRefs(
          f.scopeType,
          f.scopeIds,
          graphSnapshot,
        ),
        starts_at_utc: f.startsAtUtc.toISOString(),
        ends_at_utc: f.endsAtUtc.toISOString(),
      })),
      existing_windows: overlappingWindows
        .filter((w) => w.status === 'SCHEDULED' || w.status === 'ACTIVE')
        .map((w) => ({
          window_id: w.windowId,
          resolved_asset_refs: [...w.resolvedAssetRefs],
          starts_at_utc: w.startsAtUtc.toISOString(),
          ends_at_utc: w.endsAtUtc.toISOString(),
          status: w.status as 'SCHEDULED' | 'ACTIVE',
        })),
      incident_id: input.proposal.incidentId,
      ticket_id: input.proposal.ticketId,
      pm_occurrence_id: input.proposal.pmOccurrenceId,
    };
  }

  private resolveCallbackBaseUrl(): string {
    return (
      this.config.get<string>('SCHEDULING_AGENT_CALLBACK_BASE_URL') ??
      this.config.get<string>('CORE_CALLBACK_BASE_URL') ??
      this.config.get<string>('CORE_BASE_URL') ??
      'http://127.0.0.1:3000'
    ).replace(/\/+$/, '');
  }

  private async appendAudit(
    proposalId: string,
    sequence: number,
    actor: SchedulingActor,
    action: string,
    changes: readonly AuditFactChangeV2[],
    occurredAt: Date,
    context: Parameters<OutboxWriterPort['append']>[1],
  ): Promise<void> {
    const audit: AuditFactV2 = {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: 'scheduling',
      occurred_at: occurredAt.toISOString(),
      resource: { type: 'scheduling.proposal', id: proposalId, sequence },
      payload: {
        actor: { type: actor.type, id: actor.id },
        action,
        changes: [...changes],
      },
      context: actor.context ?? {},
    };
    await this.outbox.append(audit, context);
  }

  private async bestEffortSignal(
    fn: () => Promise<void> | undefined,
  ): Promise<void> {
    try {
      await fn();
    } catch (error) {
      this.logger.warn(
        `Best-effort workflow signal failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

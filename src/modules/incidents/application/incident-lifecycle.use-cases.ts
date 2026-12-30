import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import {
  ASSET_GRAPH_QUERIES_PORT,
  type AssetGraphQueriesPort,
  type AssetRef,
} from '@modules/asset-topology';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
  OUTBOX_WRITER_PORT,
  UNIT_OF_WORK_PORT,
  type AuditFactV2,
  type OutboxWriterPort,
  type UnitOfWorkContext,
  type UnitOfWorkPort,
} from '@platform/events';
import type { IncidentLifecycleCommandsPort } from '../contracts/incident-correlator.contract';
import {
  INCIDENT_INVESTIGATION_REQUESTED_EVENT_TYPE,
  INCIDENT_INVESTIGATION_REQUESTED_EVENT_VERSION,
  type IncidentInvestigationRequestedFact,
} from '../contracts/investigation-events.contract';
import {
  NOTIFICATION_DISPATCH_REQUESTED_EVENT_TYPE,
  NOTIFICATION_DISPATCH_REQUESTED_EVENT_VERSION,
} from '@modules/notifications/contracts';
import {
  INCIDENT_FEEDBACK_SUBMITTED_EVENT_TYPE,
  INCIDENT_FEEDBACK_SUBMITTED_EVENT_VERSION,
  type IncidentFeedbackLabel,
  type IncidentFeedbackSubmittedFact,
} from '../contracts/v1/feedback-events.v1';
import {
  assertTransition,
  canAcceptInvestigation,
  canCreateTicketDraft,
  completeInvestigationRun,
  failInvestigationRun,
  requestInvestigation,
  startInvestigation,
  type IncidentEventRecord,
  type IncidentRecord,
  type IncidentSeverity,
  type IncidentTicketDraftRecord,
  type InvestigationReportRecord,
} from '../domain/incident';
import {
  IncidentIdempotencyConflictError,
  IncidentNotFoundError,
  IncidentStateConflictError,
} from '../domain/incident.errors';
import { IncidentEventBusService } from './incident-event-bus.service';
import {
  serializeIncidentDetail,
  serializeTicketDraft,
} from './incident-serializer';
import type {
  IncidentStorePort,
  ListIncidentsFilter,
  ListIncidentsPage,
} from './incident-store.port';
import {
  INCIDENT_CLOCK,
  INCIDENT_ID_GENERATOR,
  INCIDENT_STORE,
} from './incident-store.token';
import {
  INVESTIGATION_WORKFLOW_SIGNAL_PORT,
  type InvestigationWorkflowSignalPort,
} from './investigation-workflow-signal.port';

export interface IncidentActor {
  readonly type: string;
  readonly id: string;
  readonly context?: {
    readonly request_id?: string;
    readonly trace_id?: string;
  };
}

export interface IncidentDetailResult {
  readonly incident: IncidentRecord;
  readonly blastRadiusAssetRefs: readonly string[];
}

@Injectable()
export class IncidentLifecycleUseCases implements IncidentLifecycleCommandsPort {
  private readonly logger = new Logger(IncidentLifecycleUseCases.name);

  constructor(
    @Inject(INCIDENT_STORE) private readonly store: IncidentStorePort,
    @Inject(ASSET_GRAPH_QUERIES_PORT)
    private readonly assetGraph: AssetGraphQueriesPort,
    @Inject(UNIT_OF_WORK_PORT) private readonly unitOfWork: UnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT) private readonly outbox: OutboxWriterPort,
    private readonly eventBus: IncidentEventBusService,
    @Inject(INCIDENT_CLOCK)
    private readonly now: () => Date = () => new Date(),
    @Inject(INCIDENT_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
    @Optional()
    @Inject(ConfigService)
    private readonly config?: ConfigService,
    @Optional()
    @Inject(INVESTIGATION_WORKFLOW_SIGNAL_PORT)
    private readonly workflowSignal?: InvestigationWorkflowSignalPort,
  ) {}

  listIncidents(filter: ListIncidentsFilter): Promise<ListIncidentsPage> {
    return this.store.listIncidents(filter);
  }

  async getIncidentDetail(incidentId: string): Promise<IncidentDetailResult> {
    const incident = await this.store.findById(incidentId);
    if (!incident) {
      throw new IncidentNotFoundError(incidentId);
    }
    const blastRadiusAssetRefs = await this.computeBlastRefs(incident);
    return { incident, blastRadiusAssetRefs };
  }

  async confirmIncident(
    incidentId: string,
    reason: string | undefined,
    idempotencyKey: string | undefined,
    actor: IncidentActor,
  ): Promise<Readonly<Record<string, unknown>>> {
    return this.runIdempotentOperation(
      'confirm',
      idempotencyKey,
      { incidentId, reason: reason ?? null },
      async (context, enqueueEvent) => {
        const current = await this.requireIncident(incidentId, context);
        assertTransition(current.status, 'OPEN');
        const currentNow = this.now();
        const autoInvestigate =
          this.config?.get<boolean>('INCIDENT_AUTO_INVESTIGATION_ENABLED') ===
          true;
        const investigationId = autoInvestigate
          ? `inv-${this.generateId()}`
          : null;
        let nextRecord: IncidentRecord = {
          ...current,
          status: 'OPEN',
          updatedAt: currentNow,
        };
        if (investigationId) {
          nextRecord = requestInvestigation(
            nextRecord,
            investigationId,
            currentNow,
          );
        }

        const saved = await this.store.saveIncident(nextRecord, context);
        const event = await this.store.appendEvent(
          {
            eventId: this.generateId(),
            type: 'incident.status_changed',
            incidentId: saved.incidentId,
            occurredAt: currentNow,
            payload: { previous_status: current.status, status: saved.status },
          },
          context,
        );
        const eventsToPublish = [event];

        await this.outbox.append(
          this.auditFact(
            saved,
            actor,
            'incidents.incident.confirmed',
            [
              { field: 'status', before: current.status, after: saved.status },
              ...(reason ? [{ field: 'confirm_reason', after: reason }] : []),
            ],
            currentNow,
          ),
          context,
        );

        await this.outbox.append(
          this.notificationRequestedFact(
            saved,
            'incident.confirmed',
            `Incident confirmed (${saved.severity}): ${saved.title}`,
            currentNow,
            actor,
          ),
          context,
        );

        if (investigationId) {
          const reqEvent = await this.store.appendEvent(
            {
              eventId: this.generateId(),
              type: 'incident.investigation_requested',
              incidentId: saved.incidentId,
              occurredAt: currentNow,
              payload: { investigation_id: investigationId },
            },
            context,
          );
          eventsToPublish.push(reqEvent);
          await this.outbox.append(
            this.investigationRequestedFact(
              saved,
              investigationId,
              currentNow,
              actor,
            ),
            context,
          );
        }

        for (const ev of eventsToPublish) {
          enqueueEvent(ev);
        }
        const blast = await this.computeBlastRefs(saved);
        return serializeIncidentDetail(saved, blast);
      },
    );
  }

  async dismissIncident(
    incidentId: string,
    reason: string,
    idempotencyKey: string | undefined,
    actor: IncidentActor,
  ): Promise<Readonly<Record<string, unknown>>> {
    return this.runIdempotentOperation(
      'dismiss',
      idempotencyKey,
      { incidentId, reason },
      async (context, enqueueEvent) => {
        const current = await this.requireIncident(incidentId, context);
        assertTransition(current.status, 'DISMISSED');
        const currentNow = this.now();
        const saved = await this.store.saveIncident(
          {
            ...current,
            status: 'DISMISSED',
            dismissReason: reason,
            updatedAt: currentNow,
          },
          context,
        );
        const event = await this.store.appendEvent(
          {
            eventId: this.generateId(),
            type: 'incident.status_changed',
            incidentId: saved.incidentId,
            occurredAt: currentNow,
            payload: { previous_status: current.status, status: saved.status },
          },
          context,
        );
        await this.outbox.append(
          this.auditFact(
            saved,
            actor,
            'incidents.incident.dismissed',
            [
              { field: 'status', before: current.status, after: saved.status },
              { field: 'dismiss_reason', after: reason },
            ],
            currentNow,
          ),
          context,
        );
        enqueueEvent(event);
        const blast = await this.computeBlastRefs(saved);
        return serializeIncidentDetail(saved, blast);
      },
    );
  }

  /**
   * Bulk-dismisses CANDIDATE Incidents in a single UnitOfWork transaction
   * with partial-success reporting (`dismissed_incident_ids` + `skipped[]`).
   */
  async bulkDismissIncidents(
    incidentIds: readonly string[],
    reason: string,
    idempotencyKey: string | undefined,
    actor: IncidentActor,
  ): Promise<Readonly<Record<string, unknown>>> {
    const uniqueIds = [...new Set(incidentIds)];
    return this.runIdempotentOperation(
      'bulk-dismiss',
      idempotencyKey,
      { incidentIds: uniqueIds, reason },
      async (context, enqueueEvent) => {
        const currentNow = this.now();
        const dismissedIds: string[] = [];
        const skipped: {
          readonly incident_id: string;
          readonly code: 'NOT_FOUND' | 'STATE_CONFLICT';
          readonly message: string;
        }[] = [];

        for (const id of uniqueIds) {
          const current = await this.store.findById(id, context);
          if (!current) {
            skipped.push({
              incident_id: id,
              code: 'NOT_FOUND',
              message: `Incident "${id}" was not found`,
            });
            continue;
          }
          if (current.status !== 'CANDIDATE') {
            skipped.push({
              incident_id: id,
              code: 'STATE_CONFLICT',
              message: `Cannot transition Incident from ${current.status} to DISMISSED`,
            });
            continue;
          }

          const saved = await this.store.saveIncident(
            {
              ...current,
              status: 'DISMISSED',
              dismissReason: reason,
              updatedAt: currentNow,
            },
            context,
          );
          const event = await this.store.appendEvent(
            {
              eventId: this.generateId(),
              type: 'incident.status_changed',
              incidentId: saved.incidentId,
              occurredAt: currentNow,
              payload: {
                previous_status: current.status,
                status: saved.status,
              },
            },
            context,
          );
          await this.outbox.append(
            this.auditFact(
              saved,
              actor,
              'incidents.incident.dismissed',
              [
                {
                  field: 'status',
                  before: current.status,
                  after: saved.status,
                },
                { field: 'dismiss_reason', after: reason },
                { field: 'bulk', after: true },
              ],
              currentNow,
            ),
            context,
          );
          enqueueEvent(event);
          dismissedIds.push(saved.incidentId);
        }

        return {
          dismissed_incident_ids: dismissedIds,
          dismissed_count: dismissedIds.length,
          skipped_count: skipped.length,
          skipped,
        };
      },
    );
  }

  async overrideSeverity(
    incidentId: string,
    severity: IncidentSeverity,
    reason: string,
    actor: IncidentActor,
  ): Promise<Readonly<Record<string, unknown>>> {
    return this.unitOfWork.run(async (context) => {
      const current = await this.requireIncident(incidentId, context);
      if (current.status === 'DISMISSED' || current.status === 'CLOSED') {
        throw new IncidentStateConflictError(
          `Cannot override severity on terminal Incident in status ${current.status}`,
        );
      }
      const currentNow = this.now();
      const saved = await this.store.saveIncident(
        {
          ...current,
          severity,
          severityOverridden: true,
          updatedAt: currentNow,
        },
        context,
      );
      await this.outbox.append(
        this.auditFact(
          saved,
          actor,
          'incidents.incident.severity_overridden',
          [
            {
              field: 'severity',
              before: current.severity,
              after: saved.severity,
            },
            { field: 'override_reason', after: reason },
          ],
          currentNow,
        ),
        context,
      );
      if (severityRank(saved.severity) > severityRank(current.severity)) {
        await this.outbox.append(
          this.notificationRequestedFact(
            saved,
            'incident.severity_escalated',
            `Severity escalated ${current.severity} -> ${saved.severity}: ${reason}`,
            currentNow,
            actor,
          ),
          context,
        );
      }
      const blast = await this.computeBlastRefs(saved);
      return serializeIncidentDetail(saved, blast);
    });
  }

  async submitInvestigation(
    incidentId: string,
    report: InvestigationReportRecord,
    actor: IncidentActor,
  ): Promise<Readonly<Record<string, unknown>>> {
    let committedEvents: IncidentEventRecord[] = [];
    const serialized = await this.unitOfWork.run(async (context) => {
      const txEvents: IncidentEventRecord[] = [];
      const current = await this.requireIncident(incidentId, context);
      if (!canAcceptInvestigation(current.status)) {
        throw new IncidentStateConflictError(
          `Cannot submit investigation while Incident is in status ${current.status}`,
        );
      }
      const currentNow = this.now();
      const alreadyStored = current.investigations.some(
        (inv) => inv.investigation_id === report.investigation_id,
      );
      const nextInvestigations = alreadyStored
        ? current.investigations
        : [...current.investigations, report];
      const topHypothesisRef = report.hypotheses[0]?.root_asset_ref;
      const withReport: IncidentRecord = {
        ...current,
        rootAssetRef: current.rootAssetRef ?? topHypothesisRef ?? null,
        investigations: nextInvestigations,
        updatedAt: currentNow,
      };
      const withCompletedRun = completeInvestigationRun(
        withReport,
        report.investigation_id,
        currentNow,
      );
      const saved = await this.store.saveIncident(withCompletedRun, context);
      const event = await this.store.appendEvent(
        {
          eventId: this.generateId(),
          type: 'incident.investigation_ready',
          incidentId: saved.incidentId,
          occurredAt: currentNow,
          payload: {
            investigation_id: report.investigation_id,
            model: report.model,
            top_root_asset_ref: topHypothesisRef ?? null,
          },
        },
        context,
      );
      await this.outbox.append(
        this.auditFact(
          saved,
          actor,
          'incidents.investigation.submitted',
          [
            { field: 'investigation_id', after: report.investigation_id },
            { field: 'model', after: report.model },
          ],
          currentNow,
        ),
        context,
      );
      txEvents.push(event);
      const blast = await this.computeBlastRefs(saved);
      const result = serializeIncidentDetail(saved, blast);
      committedEvents = txEvents;
      return result;
    });
    for (const ev of committedEvents) {
      this.eventBus.publish(ev);
    }

    if (this.workflowSignal) {
      try {
        await this.workflowSignal.reportReceived({
          investigationId: report.investigation_id,
          incidentId,
        });
      } catch (error) {
        this.logger.warn(
          `Best-effort workflow signal failed for investigation ${report.investigation_id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    return serialized;
  }

  /**
   * Queues a new AI investigation run for an active `OPEN` or `INVESTIGATING` Incident.
   * Useful when an earlier run failed, timed out, or the operator wants a fresh brief.
   */
  async retryInvestigation(
    incidentId: string,
    idempotencyKey: string | undefined,
    actor: IncidentActor,
  ): Promise<Readonly<Record<string, unknown>>> {
    return this.runIdempotentOperation(
      'investigate',
      idempotencyKey,
      { incidentId },
      async (context, enqueueEvent) => {
        const current = await this.requireIncident(incidentId, context);
        if (!canAcceptInvestigation(current.status)) {
          throw new IncidentStateConflictError(
            `Cannot request investigation while Incident is in status ${current.status}`,
          );
        }
        const currentNow = this.now();
        const investigationId = `inv-${this.generateId()}`;
        const nextRecord = requestInvestigation(
          current,
          investigationId,
          currentNow,
        );
        const saved = await this.store.saveIncident(nextRecord, context);
        const reqEvent = await this.store.appendEvent(
          {
            eventId: this.generateId(),
            type: 'incident.investigation_requested',
            incidentId: saved.incidentId,
            occurredAt: currentNow,
            payload: { investigation_id: investigationId, retry: true },
          },
          context,
        );
        await this.outbox.append(
          this.auditFact(
            saved,
            actor,
            'incidents.investigation.retry_requested',
            [{ field: 'investigation_id', after: investigationId }],
            currentNow,
          ),
          context,
        );
        await this.outbox.append(
          this.investigationRequestedFact(
            saved,
            investigationId,
            currentNow,
            actor,
          ),
          context,
        );
        enqueueEvent(reqEvent);
        const blast = await this.computeBlastRefs(saved);
        return serializeIncidentDetail(saved, blast);
      },
    );
  }

  /**
   * Records engineer feedback for an Incident investigation and emits
   * `incidents.feedback.submitted` (v1) to the outbox for the knowledge flywheel.
   */
  async submitFeedback(
    incidentId: string,
    input: {
      readonly investigation_id?: string | null;
      readonly label: IncidentFeedbackLabel;
      readonly confirmed_root_cause?: string | null;
      readonly effective_steps?: readonly string[];
      readonly verified_by_engineer?: boolean;
      readonly notes?: string | null;
    },
    idempotencyKey: string | undefined,
    actor: IncidentActor,
  ): Promise<Readonly<Record<string, unknown>>> {
    return this.runIdempotentOperation(
      'feedback',
      idempotencyKey,
      { incidentId, ...input },
      async (context) => {
        const current = await this.requireIncident(incidentId, context);
        const currentNow = this.now();
        const submittedAt = currentNow.toISOString();
        const eventId = this.generateId();
        const investigationId = input.investigation_id ?? null;
        const confirmedRootCause = input.confirmed_root_cause ?? null;
        const effectiveSteps = input.effective_steps ?? [];
        const verifiedByEngineer = input.verified_by_engineer ?? false;
        const notes = input.notes ?? null;
        const { assetType, service } =
          await this.resolveFeedbackAssetContext(current);

        const feedbackFact: IncidentFeedbackSubmittedFact = {
          event_id: eventId,
          event_type: INCIDENT_FEEDBACK_SUBMITTED_EVENT_TYPE,
          event_version: INCIDENT_FEEDBACK_SUBMITTED_EVENT_VERSION,
          producer: 'incidents',
          occurred_at: submittedAt,
          resource: {
            type: 'incidents.incident',
            id: current.incidentId,
            sequence: current.auditSequence,
          },
          payload: {
            incident_id: current.incidentId,
            investigation_id: investigationId,
            label: input.label,
            confirmed_root_cause: confirmedRootCause,
            effective_steps: effectiveSteps,
            verified_by_engineer: verifiedByEngineer,
            asset_type: assetType,
            service,
            notes,
            submitted_at: submittedAt,
          },
          context: actor.context ?? {},
        };

        await this.outbox.append(feedbackFact, context);
        await this.outbox.append(
          this.auditFact(
            current,
            actor,
            'incidents.feedback.submitted',
            [
              { field: 'label', after: input.label },
              {
                field: 'verified_by_engineer',
                after: verifiedByEngineer,
              },
              ...(investigationId
                ? [{ field: 'investigation_id', after: investigationId }]
                : []),
            ],
            currentNow,
          ),
          context,
        );

        return {
          incident_id: current.incidentId,
          investigation_id: investigationId,
          label: input.label,
          verified_by_engineer: verifiedByEngineer,
          submitted_at: submittedAt,
          event_id: eventId,
        };
      },
    );
  }

  async startInvestigationRun(
    incidentId: string,
    investigationId: string,
  ): Promise<{ readonly status: 'STARTED' | 'SKIPPED' }> {
    let committedEvents: IncidentEventRecord[] = [];
    const result = await this.unitOfWork.run(async (context) => {
      const current = await this.requireIncident(incidentId, context);
      const currentNow = this.now();
      const transition = startInvestigation(
        current,
        investigationId,
        currentNow,
      );
      if (transition.skipped) {
        return { status: 'SKIPPED' as const };
      }
      const saved = await this.store.saveIncident(transition.incident, context);
      const toPublish = [];
      if (current.status === 'OPEN') {
        toPublish.push(
          await this.store.appendEvent(
            {
              eventId: this.generateId(),
              type: 'incident.status_changed',
              incidentId: saved.incidentId,
              occurredAt: currentNow,
              payload: {
                previous_status: current.status,
                status: saved.status,
              },
            },
            context,
          ),
        );
      }
      if (transition.started) {
        toPublish.push(
          await this.store.appendEvent(
            {
              eventId: this.generateId(),
              type: 'incident.investigation_started',
              incidentId: saved.incidentId,
              occurredAt: currentNow,
              payload: { investigation_id: investigationId },
            },
            context,
          ),
        );
        await this.outbox.append(
          this.auditFact(
            saved,
            { type: 'system', id: 'restate:investigation-workflow' },
            'incidents.investigation.started',
            [
              { field: 'status', before: current.status, after: saved.status },
              { field: 'investigation_id', after: investigationId },
            ],
            currentNow,
          ),
          context,
        );
      }
      committedEvents = toPublish;
      return { status: 'STARTED' as const };
    });
    for (const ev of committedEvents) {
      this.eventBus.publish(ev);
    }
    return result;
  }

  async recordInvestigationFailure(
    incidentId: string,
    investigationId: string,
    failureCode: string,
  ): Promise<void> {
    let committedEvents: IncidentEventRecord[] = [];
    await this.unitOfWork.run(async (context) => {
      const current = await this.store.findById(incidentId, context);
      if (!current) return;
      const currentNow = this.now();
      const res = failInvestigationRun(
        current,
        investigationId,
        failureCode,
        currentNow,
      );
      if (!res.updated) return;
      const saved = await this.store.saveIncident(res.incident, context);
      const ev = await this.store.appendEvent(
        {
          eventId: this.generateId(),
          type: 'incident.investigation_failed',
          incidentId: saved.incidentId,
          occurredAt: currentNow,
          payload: {
            investigation_id: investigationId,
            failure_code: failureCode,
          },
        },
        context,
      );
      await this.outbox.append(
        this.auditFact(
          saved,
          { type: 'system', id: 'restate:investigation-workflow' },
          'incidents.investigation.failed',
          [
            { field: 'investigation_id', after: investigationId },
            { field: 'failure_code', after: failureCode },
          ],
          currentNow,
        ),
        context,
      );
      committedEvents = [ev];
    });
    for (const ev of committedEvents) {
      this.eventBus.publish(ev);
    }
  }

  /** Lists persisted Ticket Drafts for an Incident (newest first). */
  async listTicketDrafts(
    incidentId: string,
  ): Promise<readonly ReturnType<typeof serializeTicketDraft>[]> {
    await this.requireIncident(incidentId);
    const drafts = await this.store.listTicketDraftsByIncident(incidentId);
    return drafts.map(serializeTicketDraft);
  }

  /** Records an early failure reported by AI Runtime and aborts Restate wait. */
  async reportInvestigationFailureFromAgent(
    incidentId: string,
    investigationId: string,
    failureCode: string,
  ): Promise<{
    readonly incident_id: string;
    readonly investigation_id: string;
    readonly status: 'FAILED';
    readonly failure_code: string;
  }> {
    await this.recordInvestigationFailure(
      incidentId,
      investigationId,
      failureCode,
    );
    if (this.workflowSignal?.reportFailed) {
      try {
        await this.workflowSignal.reportFailed({
          incidentId,
          investigationId,
          failureCode,
        });
      } catch (error) {
        this.logger.warn(
          `Best-effort workflow failure signal failed for investigation ${investigationId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return {
      incident_id: incidentId,
      investigation_id: investigationId,
      status: 'FAILED',
      failure_code: failureCode,
    };
  }

  async prepareTicketDraft(
    incidentId: string,
    input: {
      readonly title: string;
      readonly description: string;
      readonly asset_ids?: readonly string[];
    },
    idempotencyKey: string | undefined,
    actor: IncidentActor,
  ): Promise<Readonly<Record<string, unknown>>> {
    return this.runIdempotentOperation(
      'ticket-draft',
      idempotencyKey,
      { incidentId, ...input },
      async (context) => {
        const current = await this.requireIncident(incidentId, context);
        if (!canCreateTicketDraft(current.status)) {
          throw new IncidentStateConflictError(
            `Ticket draft requires confirmed active Incident, got ${current.status}`,
          );
        }
        const currentNow = this.now();
        const derivedAssetIds =
          input.asset_ids && input.asset_ids.length > 0
            ? input.asset_ids
            : current.assetRefs
                .filter((ref) => ref.startsWith('asset:'))
                .map((ref) => ref.slice('asset:'.length));

        const draft: IncidentTicketDraftRecord = {
          draftId: `draft-${this.generateId()}`,
          revision: '1',
          incidentId: current.incidentId,
          title: input.title,
          description: input.description,
          assetIds: derivedAssetIds,
          createdAt: currentNow,
        };

        const saved = await this.store.saveTicketDraft(draft, context);
        await this.outbox.append(
          this.auditFact(
            current,
            actor,
            'incidents.ticket_draft.created',
            [
              { field: 'draft_id', after: saved.draftId },
              { field: 'revision', after: saved.revision },
            ],
            currentNow,
          ),
          context,
        );
        return serializeTicketDraft(saved);
      },
    );
  }

  async resolveIncident(
    incidentId: string,
    resolutionSummary: string,
    idempotencyKey: string | undefined,
    actor: IncidentActor,
  ): Promise<Readonly<Record<string, unknown>>> {
    return this.runIdempotentOperation(
      'resolve',
      idempotencyKey,
      { incidentId, resolutionSummary },
      async (context, enqueueEvent) => {
        const current = await this.requireIncident(incidentId, context);
        assertTransition(current.status, 'RESOLVED');
        const currentNow = this.now();
        const saved = await this.store.saveIncident(
          {
            ...current,
            status: 'RESOLVED',
            resolutionSummary,
            updatedAt: currentNow,
          },
          context,
        );
        const event = await this.store.appendEvent(
          {
            eventId: this.generateId(),
            type: 'incident.status_changed',
            incidentId: saved.incidentId,
            occurredAt: currentNow,
            payload: { previous_status: current.status, status: saved.status },
          },
          context,
        );
        await this.outbox.append(
          this.auditFact(
            saved,
            actor,
            'incidents.incident.resolved',
            [
              { field: 'status', before: current.status, after: saved.status },
              { field: 'resolution_summary', after: resolutionSummary },
            ],
            currentNow,
          ),
          context,
        );
        enqueueEvent(event);
        const blast = await this.computeBlastRefs(saved);
        return serializeIncidentDetail(saved, blast);
      },
    );
  }

  async closeIncident(
    incidentId: string,
    closureNote: string | undefined,
    idempotencyKey: string | undefined,
    actor: IncidentActor,
  ): Promise<Readonly<Record<string, unknown>>> {
    return this.runIdempotentOperation(
      'close',
      idempotencyKey,
      { incidentId, closureNote: closureNote ?? null },
      async (context, enqueueEvent) => {
        const current = await this.requireIncident(incidentId, context);
        assertTransition(current.status, 'CLOSED');
        const currentNow = this.now();
        const saved = await this.store.saveIncident(
          {
            ...current,
            status: 'CLOSED',
            closureNote: closureNote ?? null,
            updatedAt: currentNow,
          },
          context,
        );
        const event = await this.store.appendEvent(
          {
            eventId: this.generateId(),
            type: 'incident.status_changed',
            incidentId: saved.incidentId,
            occurredAt: currentNow,
            payload: { previous_status: current.status, status: saved.status },
          },
          context,
        );
        await this.outbox.append(
          this.auditFact(
            saved,
            actor,
            'incidents.incident.closed',
            [
              { field: 'status', before: current.status, after: saved.status },
              ...(closureNote
                ? [{ field: 'closure_note', after: closureNote }]
                : []),
            ],
            currentNow,
          ),
          context,
        );
        enqueueEvent(event);
        const blast = await this.computeBlastRefs(saved);
        return serializeIncidentDetail(saved, blast);
      },
    );
  }

  async attachTicket(
    incidentId: string,
    ticketId: number,
    actor: { readonly type: string; readonly id: string },
  ): Promise<void> {
    await this.unitOfWork.run(async (context) => {
      const current = await this.requireIncident(incidentId, context);
      if (current.ticketId === ticketId) {
        return;
      }
      const currentNow = this.now();
      const saved = await this.store.saveIncident(
        {
          ...current,
          ticketId,
          updatedAt: currentNow,
        },
        context,
      );
      await this.outbox.append(
        this.auditFact(
          saved,
          actor,
          'incidents.incident.ticket_linked',
          [{ field: 'ticket_id', before: current.ticketId, after: ticketId }],
          currentNow,
        ),
        context,
      );
    });
  }

  async markRemediating(
    incidentId: string,
    activityId: string,
    ticketId: number,
    actor: { readonly type: string; readonly id: string },
    context: UnitOfWorkContext,
  ): Promise<void> {
    const current = await this.requireIncident(incidentId, context);
    const nextActivities = current.maintenanceActivityIds.includes(activityId)
      ? current.maintenanceActivityIds
      : [...current.maintenanceActivityIds, activityId];
    let nextStatus = current.status;
    if (current.status === 'OPEN' || current.status === 'INVESTIGATING') {
      assertTransition(current.status, 'REMEDIATING');
      nextStatus = 'REMEDIATING';
    }
    const currentNow = this.now();
    const saved = await this.store.saveIncident(
      {
        ...current,
        status: nextStatus,
        ticketId: current.ticketId ?? ticketId,
        maintenanceActivityIds: nextActivities,
        updatedAt: currentNow,
      },
      context,
    );
    if (nextStatus !== current.status) {
      const event = await this.store.appendEvent(
        {
          eventId: this.generateId(),
          type: 'incident.status_changed',
          incidentId: saved.incidentId,
          occurredAt: currentNow,
          payload: { previous_status: current.status, status: saved.status },
        },
        context,
      );
      this.eventBus.publish(event);
    }
    await this.outbox.append(
      this.auditFact(
        saved,
        actor,
        'incidents.incident.remediating_linked',
        [
          { field: 'activity_id', after: activityId },
          { field: 'ticket_id', after: ticketId },
        ],
        currentNow,
      ),
      context,
    );
  }

  private async runIdempotentOperation(
    operation: string,
    idempotencyKey: string | undefined,
    payloadInput: unknown,
    handler: (
      context: UnitOfWorkContext,
      enqueueEvent: (event: IncidentEventRecord) => void,
    ) => Promise<Readonly<Record<string, unknown>>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    if (!idempotencyKey) {
      let committedEvents: IncidentEventRecord[] = [];
      const result = await this.unitOfWork.run(async (context) => {
        const txEvents: IncidentEventRecord[] = [];
        const res = await handler(context, (ev) => txEvents.push(ev));
        committedEvents = txEvents;
        return res;
      });
      for (const ev of committedEvents) {
        this.eventBus.publish(ev);
      }
      return result;
    }
    const payloadHash = createHash('sha256')
      .update(JSON.stringify({ operation, payloadInput }))
      .digest('hex');

    const cached = await this.store.findIdempotency(idempotencyKey);
    if (cached) {
      if (
        cached.payloadHash !== payloadHash ||
        cached.operation !== operation
      ) {
        throw new IncidentIdempotencyConflictError(idempotencyKey);
      }
      return cached.responsePayload;
    }

    let committedEvents: IncidentEventRecord[] = [];
    const result = await this.unitOfWork.run(async (context) => {
      const txEvents: IncidentEventRecord[] = [];
      const cachedInTx = await this.store.findIdempotency(
        idempotencyKey,
        context,
      );
      if (cachedInTx) {
        if (
          cachedInTx.payloadHash !== payloadHash ||
          cachedInTx.operation !== operation
        ) {
          throw new IncidentIdempotencyConflictError(idempotencyKey);
        }
        return cachedInTx.responsePayload;
      }

      const responsePayload = await handler(context, (ev) => txEvents.push(ev));
      await this.store.saveIdempotency(
        {
          key: idempotencyKey,
          operation,
          payloadHash,
          responsePayload,
        },
        context,
      );
      committedEvents = txEvents;
      return responsePayload;
    });
    for (const ev of committedEvents) {
      this.eventBus.publish(ev);
    }
    return result;
  }

  private async requireIncident(
    incidentId: string,
    context?: UnitOfWorkContext,
  ): Promise<IncidentRecord> {
    const found = await this.store.findById(incidentId, context);
    if (!found) {
      throw new IncidentNotFoundError(incidentId);
    }
    return found;
  }

  private async resolveFeedbackAssetContext(
    incident: IncidentRecord,
  ): Promise<{ assetType: string; service: string | null }> {
    const primaryRef = incident.rootAssetRef ?? incident.assetRefs[0] ?? null;
    const alertService =
      incident.alerts
        .map((a) => a.labels['service_name'] ?? a.labels['service'] ?? null)
        .find((s): s is string => Boolean(s && s.trim())) ?? null;

    if (primaryRef) {
      try {
        const snapshot = await this.assetGraph.getSnapshot(
          incident.siteId ? { site_id: incident.siteId } : undefined,
        );
        const node = snapshot?.nodes.find((n) => n.ref === primaryRef);
        if (node) {
          const rawType = (node.asset_type ?? node.kind).toUpperCase();
          const normalized = rawType === 'ASSET' ? 'NODE' : rawType;
          const nodeService =
            node.labels['service_name'] ?? node.labels['service'] ?? null;
          return {
            assetType: normalized,
            service: nodeService ?? alertService,
          };
        }
      } catch (error) {
        this.logger.warn(
          `Asset graph lookup skipped for feedback incident=${incident.incidentId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const refLower = (primaryRef ?? '').toLowerCase();
    const prefix = refLower.split(':', 1)[0];
    let inferred = 'NODE';
    if (prefix === 'workload') inferred = 'WORKLOAD';
    else if (prefix === 'rack') inferred = 'RACK';
    else if (prefix === 'room') inferred = 'ROOM';
    else if (prefix === 'site') inferred = 'SITE';
    else if (refLower.includes('crac') || refLower.includes('cool'))
      inferred = 'COOLING';
    return { assetType: inferred, service: alertService };
  }

  private async computeBlastRefs(
    incident: IncidentRecord,
  ): Promise<readonly string[]> {
    const rootRef = incident.rootAssetRef ?? incident.assetRefs[0];
    if (!rootRef) {
      return [];
    }
    const result = await this.assetGraph.computeBlastRadius(
      rootRef as AssetRef,
      2,
    );
    if (!result) {
      return [];
    }
    return result.impacted.map((item) => item.asset_ref);
  }

  private auditFact(
    incident: IncidentRecord,
    actor: IncidentActor,
    action: string,
    changes: AuditFactV2['payload']['changes'],
    occurredAt: Date,
  ): AuditFactV2 {
    return {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: 'incidents',
      occurred_at: occurredAt.toISOString(),
      resource: {
        type: 'incidents.incident',
        id: incident.incidentId,
        sequence: incident.auditSequence,
      },
      payload: {
        actor: { type: actor.type, id: actor.id },
        action,
        changes,
      },
      context: actor.context ?? {},
    };
  }

  private investigationRequestedFact(
    incident: IncidentRecord,
    investigationId: string,
    occurredAt: Date,
    actor: IncidentActor,
  ): IncidentInvestigationRequestedFact {
    return {
      event_id: this.generateId(),
      event_type: INCIDENT_INVESTIGATION_REQUESTED_EVENT_TYPE,
      event_version: INCIDENT_INVESTIGATION_REQUESTED_EVENT_VERSION,
      producer: 'incidents',
      occurred_at: occurredAt.toISOString(),
      resource: {
        type: 'incidents.incident',
        id: incident.incidentId,
        sequence: incident.auditSequence,
      },
      payload: {
        incident_id: incident.incidentId,
        investigation_id: investigationId,
      },
      context: actor.context ?? {},
    };
  }

  private notificationRequestedFact(
    incident: IncidentRecord,
    eventType: string,
    summary: string,
    occurredAt: Date,
    actor: IncidentActor,
  ) {
    return {
      event_id: this.generateId(),
      event_type: NOTIFICATION_DISPATCH_REQUESTED_EVENT_TYPE,
      event_version: NOTIFICATION_DISPATCH_REQUESTED_EVENT_VERSION,
      producer: 'incidents',
      occurred_at: occurredAt.toISOString(),
      resource: {
        type: 'incidents.incident',
        id: incident.incidentId,
        sequence: incident.auditSequence,
      },
      payload: {
        event_type: eventType,
        severity: incident.severity,
        title: incident.title,
        summary,
        incident_id: incident.incidentId,
        asset_ref: incident.rootAssetRef ?? incident.assetRefs[0] ?? null,
        site_id: incident.siteId ?? null,
        occurred_at: occurredAt.toISOString(),
      },
      context: actor.context ?? {},
    };
  }
}

function severityRank(severity: IncidentSeverity): number {
  if (severity === 'CRITICAL') return 4;
  if (severity === 'HIGH') return 3;
  if (severity === 'MEDIUM') return 2;
  return 1;
}

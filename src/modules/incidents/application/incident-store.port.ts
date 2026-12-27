import type { UnitOfWorkContext } from '@platform/events';
import type {
  IncidentEventRecord,
  IncidentEventType,
  IncidentListSort,
  IncidentRecord,
  IncidentSeverity,
  IncidentStatus,
  IncidentTicketDraftRecord,
} from '../domain/incident';

export interface IncidentListCursor {
  readonly sort: IncidentListSort;
  readonly incidentId: string;
  readonly timestamp?: Date;
  readonly severityRank?: number;
}

export interface ListIncidentsFilter {
  readonly afterIncidentId?: string;
  readonly cursor?: IncidentListCursor;
  readonly pageSize: number;
  readonly status?: IncidentStatus;
  readonly severity?: IncidentSeverity;
  readonly siteId?: string;
  readonly roomId?: string;
  readonly rackId?: string;
  readonly assetRef?: string;
  readonly from?: Date;
  readonly to?: Date;
  readonly search?: string;
  readonly sort?: IncidentListSort;
}

export interface ListIncidentsPage {
  readonly incidents: readonly IncidentRecord[];
  readonly nextCursorIncidentId: string | null;
  readonly nextCursor?: IncidentListCursor | null;
}

export interface IncidentIdempotencyRecord {
  readonly key: string;
  readonly operation: string;
  readonly payloadHash: string;
  readonly responsePayload: Readonly<Record<string, unknown>>;
}

export interface IncidentStorePort {
  acquireCorrelationLock?(
    scopeKey: string,
    context: UnitOfWorkContext,
  ): Promise<void>;
  findById(
    incidentId: string,
    context?: UnitOfWorkContext,
  ): Promise<IncidentRecord | null>;
  findByAlertFingerprint(
    fingerprint: string,
    context?: UnitOfWorkContext,
  ): Promise<IncidentRecord | null>;
  findActiveWithinWindow(
    cutoff: Date,
    context?: UnitOfWorkContext,
  ): Promise<readonly IncidentRecord[]>;
  listIncidents(filter: ListIncidentsFilter): Promise<ListIncidentsPage>;
  saveIncident(
    incident: IncidentRecord,
    context: UnitOfWorkContext,
  ): Promise<IncidentRecord>;
  saveTicketDraft(
    draft: IncidentTicketDraftRecord,
    context: UnitOfWorkContext,
  ): Promise<IncidentTicketDraftRecord>;
  findTicketDraft(
    draftId: string,
    revision: string,
    context?: UnitOfWorkContext,
  ): Promise<IncidentTicketDraftRecord | null>;
  listTicketDraftsByIncident(
    incidentId: string,
    limit?: number,
    context?: UnitOfWorkContext,
  ): Promise<readonly IncidentTicketDraftRecord[]>;
  appendEvent(
    event: {
      readonly eventId: string;
      readonly type: IncidentEventType;
      readonly incidentId: string;
      readonly occurredAt: Date;
      readonly payload: Readonly<Record<string, unknown>>;
    },
    context: UnitOfWorkContext,
  ): Promise<IncidentEventRecord>;
  listEventsAfter(
    afterSeq: number,
    limit?: number,
  ): Promise<readonly IncidentEventRecord[]>;
  findIdempotency(
    key: string,
    context?: UnitOfWorkContext,
  ): Promise<IncidentIdempotencyRecord | null>;
  saveIdempotency(
    record: IncidentIdempotencyRecord,
    context: UnitOfWorkContext,
  ): Promise<void>;
}

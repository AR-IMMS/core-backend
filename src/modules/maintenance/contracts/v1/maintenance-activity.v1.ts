import {
  businessFactVersion,
  type BusinessFactEnvelope,
} from '@platform/events';

/** Lifecycle states for a Ticket-driven Maintenance Activity. */
export type MaintenanceStatus =
  'PLANNED' | 'IN_PROGRESS' | 'COMPLETED' | 'ABORTED' | 'CANCELLED';

/** Qualified technician outcome recorded when completing an activity. */
export type MaintenanceOutcome =
  | 'RESOLVED_CONFIRMED'
  | 'PARTIAL'
  | 'UNRESOLVED'
  | 'INSPECTION_ONLY'
  | 'NO_ACTION';

/** Execution state of an individual checklist step within an activity. */
export type MaintenanceStepStatus =
  'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'SKIPPED' | 'FAILED';

/** Outbox event type emitted when a Maintenance Activity is created. */
export const MAINTENANCE_ACTIVITY_CREATED_EVENT_TYPE =
  'maintenance.activity.created';

/** Outbox event schema version for `maintenance.activity.created`. */
export const MAINTENANCE_ACTIVITY_CREATED_EVENT_VERSION =
  businessFactVersion(1);

/** Payload emitted on `maintenance.activity.created` (v1). */
export interface MaintenanceActivityCreatedPayload {
  readonly activity_id: string;
  readonly ticket_id: number;
  readonly incident_id: string | null;
  readonly actor_id: string;
  readonly schedule_id?: string | null;
  readonly occurrence_id?: string | null;
  readonly maintenance_window_id?: string | null;
}

/** Business fact envelope for Maintenance Activity creation. */
export type MaintenanceActivityCreatedFact = BusinessFactEnvelope<
  MaintenanceActivityCreatedPayload,
  typeof MAINTENANCE_ACTIVITY_CREATED_EVENT_TYPE,
  typeof MAINTENANCE_ACTIVITY_CREATED_EVENT_VERSION
>;

/** DI token for Maintenance Activity checks consumed by TicketModule. */
export const MAINTENANCE_TICKET_LINKS_PORT = Symbol(
  'MAINTENANCE_TICKET_LINKS_PORT',
);

/**
 * Public contract allowing TicketModule to verify that a Maintenance Activity
 * exists and is linked to the specified Ticket without accessing internal stores.
 */
export interface LinkedMaintenanceSummary {
  readonly id: string;
  readonly title: string;
  readonly status: MaintenanceStatus;
  readonly scheduled_start_at: string | null;
}

export interface MaintenanceTicketLinksPort {
  maintenanceActivitySummary?(
    actor: string,
    activityId: string,
    ticketId: number,
  ): Promise<LinkedMaintenanceSummary | null>;
  maintenanceActivity(
    actor: string,
    activityId: string,
    ticketId: number,
  ): Promise<boolean>;
  listActivityIdsForTicket?(ticketId: number): Promise<readonly string[]>;
}

/** DI token for creating scheduled Maintenance Activities from SchedulingModule. */
export const MAINTENANCE_ACTIVITY_COMMANDS_PORT = Symbol(
  'MAINTENANCE_ACTIVITY_COMMANDS_PORT',
);

export interface MaintenanceCommandActorV1 {
  readonly type: string;
  readonly id: string;
  readonly context?: {
    readonly request_id?: string;
    readonly trace_id?: string;
  };
}

export interface CreateScheduledMaintenanceActivityInputV1 {
  readonly ticket_id: number;
  readonly incident_id?: string | null;
  readonly title: string;
  readonly description?: string | null;
  readonly asset_ids: readonly string[];
  readonly requires_asset_lock?: boolean;
  readonly assigned_to?: string | null;
  readonly steps?: readonly {
    readonly step_id?: string;
    readonly title: string;
    readonly runbook_ref?: string | null;
  }[];
  readonly schedule_id?: string | null;
  readonly occurrence_id?: string | null;
  readonly maintenance_window_id?: string | null;
  readonly scheduled_start_at_utc?: string | null;
  readonly scheduled_end_at_utc?: string | null;
  readonly due_at_utc?: string | null;
}

export interface MaintenanceActivitySummaryV1 {
  readonly schema_version: '1.0';
  readonly activity_id: string;
  readonly ticket_id: number;
  readonly incident_id: string | null;
  readonly status: MaintenanceStatus;
  readonly schedule_id: string | null;
  readonly occurrence_id: string | null;
  readonly maintenance_window_id: string | null;
  readonly scheduled_start_at_utc: string | null;
  readonly scheduled_end_at_utc: string | null;
  readonly due_at_utc: string | null;
  readonly created_at_utc: string;
}

/**
 * Public command contract allowing SchedulingModule to create PLANNED
 * Maintenance Activities without importing internal use cases or stores.
 */
export interface MaintenanceActivityCommandsPort {
  createScheduledActivity(
    input: CreateScheduledMaintenanceActivityInputV1,
    actor: MaintenanceCommandActorV1,
    idempotencyKey?: string,
  ): Promise<MaintenanceActivitySummaryV1>;
}

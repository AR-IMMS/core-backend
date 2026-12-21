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
export interface MaintenanceTicketLinksPort {
  maintenanceActivity(
    actor: string,
    activityId: string,
    ticketId: number,
  ): Promise<boolean>;
  listActivityIdsForTicket?(ticketId: number): Promise<readonly string[]>;
}

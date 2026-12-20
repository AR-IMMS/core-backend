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
}

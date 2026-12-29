export const MAINTENANCE_TICKET_ACCESS_PORT = Symbol(
  'MAINTENANCE_TICKET_ACCESS_PORT',
);

export type MaintenanceTicketAccessCheck =
  | {
      readonly status: 'allowed';
      readonly assignedToUserId: string | null;
    }
  | {
      readonly status: 'denied' | 'not_found';
    };

export interface MaintenanceTicketAccessPort {
  verifyTicketAccess(
    actorUserId: string,
    ticketId: number,
  ): Promise<MaintenanceTicketAccessCheck>;
}

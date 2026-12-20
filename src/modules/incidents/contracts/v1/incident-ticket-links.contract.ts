/** DI token for cross-module Incident checks consumed by TicketModule. */
export const INCIDENT_TICKET_LINKS_PORT = Symbol('INCIDENT_TICKET_LINKS_PORT');

/**
 * Public contract allowing TicketModule to verify Incident confirmation
 * and load reviewed Ticket Drafts without importing internal stores.
 */
export interface IncidentTicketLinksPort {
  confirmedIncident(actor: string, incidentId: string): Promise<boolean>;
  reviewedDraft(
    actor: string,
    draftId: string,
    revision: string,
  ): Promise<{
    readonly incidentId: string;
    readonly title: string;
    readonly description: string;
    readonly assetIds: readonly string[];
  } | null>;
}

/** DI token for cross-module Incident checks consumed by TicketModule. */
export const INCIDENT_TICKET_LINKS_PORT = Symbol('INCIDENT_TICKET_LINKS_PORT');

/**
 * Public contract allowing TicketModule to verify Incident confirmation
 * and load reviewed Ticket Drafts without importing internal stores.
 */
export interface LinkedIncidentSummary {
  readonly id: string;
  readonly title: string;
  readonly severity: string;
  readonly status: string;
}

export interface IncidentTicketLinksPort {
  linkedIncidentSummary?(
    actor: string,
    incidentId: string,
  ): Promise<LinkedIncidentSummary | null>;
  confirmedIncident(actor: string, incidentId: string): Promise<boolean>;
  /** Returns true for confirmed Incidents including historical VERIFYING/RESOLVED/CLOSED states. */
  linkedIncidentVisible?(actor: string, incidentId: string): Promise<boolean>;
  /** Idempotently attaches a created Ticket ID onto the Incident without changing its status. */
  attachTicket?(
    incidentId: string,
    ticketId: number,
    actor: { readonly type: string; readonly id: string },
  ): Promise<void>;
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

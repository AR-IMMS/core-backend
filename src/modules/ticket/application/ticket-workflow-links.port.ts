import type { IncidentTicketLinksPort } from '@modules/incidents';
import type { MaintenanceTicketLinksPort } from '@modules/maintenance';

/** Owning modules must prove actor access and eligibility through public contracts. */
export interface TicketWorkflowLinksPort
  extends
    Pick<IncidentTicketLinksPort, 'linkedIncidentSummary'>,
    Pick<MaintenanceTicketLinksPort, 'maintenanceActivitySummary'> {
  confirmedIncident(actor: string, incidentId: string): Promise<boolean>;
  /** Keeps historical incident links visible after VERIFYING/RESOLVED/CLOSED. */
  linkedIncidentVisible?(actor: string, incidentId: string): Promise<boolean>;
  /** Records the newly created Ticket ID back onto the linked Incident. */
  attachTicket?(
    incidentId: string,
    ticketId: number,
    actor: { readonly type: string; readonly id: string },
  ): Promise<void>;
  maintenanceActivity(
    actor: string,
    activityId: string,
    ticketId: number,
  ): Promise<boolean>;
  listMaintenanceActivityIds?(ticketId: number): Promise<readonly string[]>;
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

export const TICKET_WORKFLOW_LINKS_PORT = Symbol('TICKET_WORKFLOW_LINKS_PORT');

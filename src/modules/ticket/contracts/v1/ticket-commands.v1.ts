/** DI token for creating Zammad Tickets from downstream Core modules. */
export const TICKET_COMMANDS_PORT = Symbol('TICKET_COMMANDS_PORT');

export interface CreateSystemTicketInputV1 {
  readonly actor_user_id: string;
  readonly idempotency_key: string;
  readonly title: string;
  readonly description: string;
  readonly priority_id: number;
  readonly business_owner_user_id: string;
  readonly assignee_user_id: string;
  readonly incident_id?: string;
  readonly asset_ids?: readonly string[];
}

export interface CreatedTicketSummaryV1 {
  readonly schema_version: '1.0';
  readonly ticket_id: number;
}

export interface TicketCommandsPort {
  createTicket(
    input: CreateSystemTicketInputV1,
  ): Promise<CreatedTicketSummaryV1>;
}

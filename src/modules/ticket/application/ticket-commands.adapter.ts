import type {
  CreatedTicketSummaryV1,
  CreateSystemTicketInputV1,
  TicketCommandsPort,
} from '../contracts';
import type { TicketWorkflow } from './ticket-workflow';

export class TicketCommandsAdapter implements TicketCommandsPort {
  constructor(private readonly workflow: TicketWorkflow) {}

  async createTicket(
    input: CreateSystemTicketInputV1,
  ): Promise<CreatedTicketSummaryV1> {
    const created = await this.workflow.create(
      {
        actor: input.actor_user_id,
        key: input.idempotency_key,
      },
      {
        title: input.title,
        description: input.description,
        priority_id: input.priority_id,
        business_owner_user_id: input.business_owner_user_id,
        assignee_user_id: input.assignee_user_id,
        incident_id: input.incident_id,
        asset_ids: input.asset_ids,
      },
    );

    return {
      schema_version: '1.0',
      ticket_id: created.externalTicketId,
    };
  }
}

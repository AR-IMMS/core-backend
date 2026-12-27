import { Global, Module } from '@nestjs/common';
import { TICKET_COMMANDS_PORT } from '@modules/ticket';
import { TicketModule } from '@modules/ticket/ticket.module';

/**
 * Global bridge registered conditionally when TICKET_API_ENABLED=true so
 * SchedulingModule can inject TICKET_COMMANDS_PORT optionally without
 * hard-importing TicketModule.
 */
@Global()
@Module({
  imports: [TicketModule],
  exports: [TicketModule, TICKET_COMMANDS_PORT],
})
export class TicketCommandsBridgeModule {}

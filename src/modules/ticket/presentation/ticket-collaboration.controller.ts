import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiParam,
  ApiTags,
  type SchemaObject,
} from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentHumanPrincipal } from '@modules/iam';
import {
  TicketCollaboration,
  ticketTagPattern,
} from '../application/ticket-collaboration';
import { relatedTicketTypes } from '../application/ticket-collaboration.port';
import {
  EmptyTicketQueryDto,
  identityResponse,
  TicketActorDto,
  TicketParamsDto,
  ticketProblem,
  ticketRequest,
} from './ticket.controller';
import { ticketTagSchema } from './ticket-workflow.schemas';
import { operation, ticketOperation } from './ticket-workflow.controller';

const mentionInput = z.strictObject({ user_id: z.uuid() });
class MentionDto extends createZodDto(mentionInput) {}
const tagsInput = z.strictObject({
  tags: z
    .array(ticketTagSchema)
    .max(20)
    .refine(
      (tags) => new Set(tags).size === tags.length,
      'Tags must be unique after normalization',
    ),
});
class TagsDto extends createZodDto(tagsInput) {}
const linkInput = z.strictObject({
  target_ticket_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  link_type: z.enum(relatedTicketTypes).optional(),
});
class RelatedTicketDto extends createZodDto(linkInput) {}
const targetId = TicketParamsDto.schema.shape.ticket_id;
class RelatedTicketParamsDto extends createZodDto(
  TicketParamsDto.schema.extend({ target_ticket_id: targetId }),
) {}
const id = { type: 'integer', minimum: 1 } as const;
const text = { type: 'string' } as const;
function object(properties: Record<string, SchemaObject>): SchemaObject {
  return { type: 'object', required: Object.keys(properties), properties };
}
const mentions = object({
  mentions: {
    type: 'array',
    items: object({
      mention_id: id,
      user: { ...identityResponse, nullable: false },
      created_at: { ...text, format: 'date-time' },
    }),
  },
});
const mentionReceipt = object({
  ticket_id: id,
  mention_id: id,
  user_id: { ...text, format: 'uuid' },
});
const tags = object({ tags: { type: 'array', items: text } });
const related = object({
  related_tickets: {
    type: 'array',
    items: object({
      ticket_id: id,
      number: text,
      title: text,
      state: {
        type: 'string',
        nullable: true,
        enum: ['NEW', 'OPEN', 'PENDING', 'CLOSED', null],
      },
      link_type: { type: 'string', enum: [...relatedTicketTypes] },
    }),
  },
});

@ApiTags('Tickets')
@ApiBearerAuth('HumanAccessToken')
@Controller('tickets')
export class TicketCollaborationController {
  constructor(private readonly collaboration: TicketCollaboration) {}

  @Get(':ticket_id/mentions')
  @Header('Cache-Control', 'no-store')
  @ticketOperation({
    summary: 'Read Ticket mentions',
    permission: 'ticket:read',
    resource: true,
    data: mentions,
  })
  mentions(
    @CurrentHumanPrincipal() actor: TicketActorDto,
    @Param() params: TicketParamsDto,
    @Query() query: EmptyTicketQueryDto,
  ) {
    void query;
    return ticketRequest(() =>
      this.collaboration.mentions(actor.userId, Number(params.ticket_id)),
    );
  }

  @Post(':ticket_id/mentions')
  @Header('Cache-Control', 'no-store')
  @ticketOperation({
    summary: 'Mention an eligible teammate',
    permission: 'ticket:work',
    resource: true,
    created: true,
    data: mentionReceipt,
    body: mentionInput,
  })
  mention(
    @CurrentHumanPrincipal() actor: TicketActorDto,
    @Param() params: TicketParamsDto,
    @Headers('idempotency-key') key: string,
    @Body() body: MentionDto,
  ) {
    return ticketRequest(() =>
      this.collaboration.mention(
        operation(actor, key),
        Number(params.ticket_id),
        body.user_id,
      ),
    );
  }

  @Get(':ticket_id/tags')
  @Header('Cache-Control', 'no-store')
  @ticketOperation({
    summary: 'Read Ticket tags',
    permission: 'ticket:read',
    resource: true,
    data: tags,
  })
  tags(
    @CurrentHumanPrincipal() actor: TicketActorDto,
    @Param() params: TicketParamsDto,
    @Query() query: EmptyTicketQueryDto,
  ) {
    void query;
    return ticketRequest(() =>
      this.collaboration.tags(actor.userId, Number(params.ticket_id)),
    );
  }

  @Put(':ticket_id/tags')
  @Header('Cache-Control', 'no-store')
  @ticketOperation({
    summary: 'Replace normalized Ticket tags',
    description:
      'Inputs are trimmed, lowercased, whitespace-hyphenated, and must be unique after normalization.',
    permission: 'ticket:work',
    resource: true,
    data: tags,
    body: z.strictObject({
      tags: z.array(z.string().min(1).max(40).regex(ticketTagPattern)).max(20),
    }),
  })
  setTags(
    @CurrentHumanPrincipal() actor: TicketActorDto,
    @Param() params: TicketParamsDto,
    @Headers('idempotency-key') key: string,
    @Body() body: TagsDto,
  ) {
    return ticketRequest(() =>
      this.collaboration.setTags(
        operation(actor, key),
        Number(params.ticket_id),
        body.tags,
      ),
    );
  }

  @Get(':ticket_id/related-tickets')
  @Header('Cache-Control', 'no-store')
  @ticketOperation({
    summary: 'Read related Tickets visible to the caller',
    permission: 'ticket:read',
    resource: true,
    data: related,
  })
  related(
    @CurrentHumanPrincipal() actor: TicketActorDto,
    @Param() params: TicketParamsDto,
    @Query() query: EmptyTicketQueryDto,
  ) {
    void query;
    return ticketRequest(() =>
      this.collaboration.related(actor.userId, Number(params.ticket_id)),
    );
  }

  @Post(':ticket_id/related-tickets')
  @Header('Cache-Control', 'no-store')
  @ticketOperation({
    summary: 'Link a visible related Ticket',
    permission: 'ticket:manage',
    resource: true,
    created: true,
    data: related,
    body: linkInput,
  })
  addRelated(
    @CurrentHumanPrincipal() actor: TicketActorDto,
    @Param() params: TicketParamsDto,
    @Headers('idempotency-key') key: string,
    @Body() body: RelatedTicketDto,
  ) {
    return ticketRequest(() =>
      this.collaboration.changeRelated(
        operation(actor, key),
        Number(params.ticket_id),
        body.target_ticket_id,
        body.link_type ?? 'normal',
      ),
    );
  }

  @Delete(':ticket_id/related-tickets/:target_ticket_id')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{16,128}$' },
  })
  @ApiParam({
    name: 'target_ticket_id',
    schema: { type: 'string', pattern: '^[1-9][0-9]{0,15}$' },
  })
  @ticketProblem(
    409,
    'Conflict or unresolved outcome. Reuse the same operation key for recovery.',
  )
  @ticketOperation({
    summary: 'Remove links to a visible related Ticket',
    permission: 'ticket:manage',
    resource: true,
    data: related,
  })
  removeRelated(
    @CurrentHumanPrincipal() actor: TicketActorDto,
    @Param() params: RelatedTicketParamsDto,
    @Headers('idempotency-key') key: string,
  ) {
    return ticketRequest(() =>
      this.collaboration.changeRelated(
        operation(actor, key),
        Number(params.ticket_id),
        Number(params.target_ticket_id),
        null,
      ),
    );
  }
}

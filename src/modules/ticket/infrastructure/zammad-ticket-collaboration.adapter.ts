import { z } from 'zod';
import {
  relatedTicketTypes,
  type RelatedTicketType,
  type TicketCollaborationPort,
} from '../application/ticket-collaboration.port';
import { TicketReadError } from '../application/ticket-read.port';
import type { ZammadReadConfig } from './zammad-read.config';
import { ZammadTicketApiClient } from './zammad-ticket-api.client';

const externalId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const tagRequest = (ticketId: number, tag: string) => ({
  item: tag,
  object: 'Ticket',
  o_id: ticketId,
});
const mentionRequest = (ticketId: number) => ({
  mentionable_type: 'Ticket',
  mentionable_id: ticketId,
});
const options = (parameters: Record<string, string | number>) =>
  new URLSearchParams(
    Object.entries(parameters).map(([key, value]) => [key, String(value)]),
  ).toString();

export class ZammadTicketCollaborationAdapter implements TicketCollaborationPort {
  private readonly http: ZammadTicketApiClient;

  constructor(config: ZammadReadConfig) {
    this.http = new ZammadTicketApiClient(config);
  }

  async mentions(ticketId: number) {
    const response = await this.http.request(
      'mentions?' + options(mentionRequest(ticketId)),
      z.object({
        mentions: z
          .array(
            z.object({
              id: externalId,
              user_id: externalId,
              mentionable_type: z.literal('Ticket'),
              mentionable_id: externalId,
              created_at: z.iso.datetime({ offset: true }),
            }),
          )
          .max(500),
      }),
    );
    if (response.mentions.some((row) => row.mentionable_id !== ticketId))
      throw new TicketReadError('INVALID_UPSTREAM_RESPONSE');
    return response.mentions.map(({ id, user_id, created_at }) => ({
      id,
      userId: user_id,
      createdAt: created_at,
    }));
  }

  async mention(ticketId: number, userId: number, marker: string) {
    if (!externalId.safeParse(userId).success)
      throw new TicketReadError('INVALID_UPSTREAM_RESPONSE');
    try {
      await this.http.request(
        'mentions',
        z.literal(true),
        'POST',
        mentionRequest(ticketId),
        201,
        userId,
      );
      return undefined;
    } catch (error) {
      if (
        !(error instanceof TicketReadError) ||
        error.code !== 'UPSTREAM_ACCESS_DENIED'
      )
        throw error;
    }
    // Zammad 7.2.2 subscribes users when it parses a data-mention-user-id Article anchor.
    // The body is generated from a validated numeric ID. Arbitrary user HTML never enters this path.
    const article = await this.http.request(
      'ticket_articles',
      z.object({ id: externalId, ticket_id: externalId }),
      'POST',
      {
        ticket_id: ticketId,
        subject: 'AR-IMMS mention ' + marker,
        type: 'note',
        sender: 'Agent',
        internal: true,
        content_type: 'text/html',
        body: '<a data-mention-user-id="' + userId + '">Mentioned teammate</a>',
      },
    );
    if (article.ticket_id !== ticketId)
      throw new TicketReadError('INVALID_UPSTREAM_RESPONSE');
    return article.id;
  }

  async tags(ticketId: number) {
    const response = await this.http.request(
      'tags?' + options({ object: 'Ticket', o_id: ticketId }),
      z.object({ tags: z.array(z.string().min(1).max(250)).max(500) }),
    );
    return response.tags;
  }

  async addTag(ticketId: number, tag: string) {
    await this.http.request(
      'tags/add',
      z.literal(true),
      'POST',
      tagRequest(ticketId, tag),
    );
  }

  async removeTag(ticketId: number, tag: string) {
    // The 7.2.2 controller renders HTTP 200, unlike its generated documentation example.
    await this.http.request(
      'tags/remove',
      z.literal(true),
      'DELETE',
      tagRequest(ticketId, tag),
      200,
    );
  }

  async related(ticketId: number) {
    const response = await this.http.request(
      'links?' +
        options({ link_object: 'Ticket', link_object_value: ticketId }),
      z.object({
        links: z
          .array(
            z.object({
              link_object: z.string(),
              link_object_value: z.unknown(),
              link_type: z.string().nullish(),
            }),
          )
          .max(1000),
      }),
    );
    return response.links.flatMap((row) => {
      if (row.link_object !== 'Ticket') return [];
      const target = externalId.safeParse(row.link_object_value);
      const type = z.enum(relatedTicketTypes).safeParse(row.link_type);
      if (!target.success)
        throw new TicketReadError('INVALID_UPSTREAM_RESPONSE');
      return type.success ? [{ targetId: target.data, type: type.data }] : [];
    });
  }

  async addRelated(
    ticketId: number,
    targetId: number,
    targetNumber: string,
    type: RelatedTicketType,
  ) {
    const link = await this.http.request(
      'links/add',
      z.object({
        link_object_source_value: externalId,
        link_object_target_value: externalId,
      }),
      'POST',
      {
        link_type: type,
        link_object_source: 'Ticket',
        link_object_source_number: targetNumber,
        link_object_target: 'Ticket',
        link_object_target_value: ticketId,
      },
    );
    if (
      link.link_object_source_value !== targetId ||
      link.link_object_target_value !== ticketId
    )
      throw new TicketReadError('INVALID_UPSTREAM_RESPONSE');
  }

  async removeRelated(
    ticketId: number,
    targetId: number,
    type: RelatedTicketType,
  ) {
    // The upstream delete resolves both directions and returns the destroyed rows.
    await this.http.request(
      'links/remove',
      z.union([z.array(z.unknown()), z.object({})]),
      'DELETE',
      {
        link_type: type,
        link_object_source: 'Ticket',
        link_object_source_value: targetId,
        link_object_target: 'Ticket',
        link_object_target_value: ticketId,
      },
      201,
    );
  }
}

export const relatedTicketTypes = ['normal', 'parent', 'child'] as const;
export type RelatedTicketType = (typeof relatedTicketTypes)[number];

export interface ExternalMention {
  readonly id: number;
  readonly userId: number;
  readonly createdAt: string;
}

export interface ExternalRelatedTicket {
  readonly targetId: number;
  readonly type: RelatedTicketType;
}

export interface TicketCollaborationPort {
  mentions(ticketId: number): Promise<readonly ExternalMention[]>;
  mention(
    ticketId: number,
    userId: number,
    marker: string,
  ): Promise<number | undefined>;
  tags(ticketId: number): Promise<readonly string[]>;
  addTag(ticketId: number, tag: string): Promise<void>;
  removeTag(ticketId: number, tag: string): Promise<void>;
  related(ticketId: number): Promise<readonly ExternalRelatedTicket[]>;
  addRelated(
    ticketId: number,
    targetId: number,
    targetNumber: string,
    type: RelatedTicketType,
  ): Promise<void>;
  removeRelated(
    ticketId: number,
    targetId: number,
    type: RelatedTicketType,
  ): Promise<void>;
}

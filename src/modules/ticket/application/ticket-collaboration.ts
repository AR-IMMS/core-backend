import type {
  HumanAccessPort,
  HumanDirectoryPort,
  PermissionCode,
} from '@modules/iam';
import {
  isTicketEligibleRole,
  type MappingScope,
} from '../domain/identity-mapping';
import type { GetAuthorizedTicket } from './get-authorized-ticket';
import type {
  RelatedTicketType,
  TicketCollaborationPort,
} from './ticket-collaboration.port';
import {
  TicketJournal,
  TicketOperationError,
  type JournalResult,
} from './ticket-journal';
import type { TicketActorOperation } from './ticket-workflow';
import type { ExternalTicket } from './ticket-read.port';
import type { TicketState, TicketUpstreamPort } from './ticket-upstream.port';

export const ticketTagPattern = /^[a-z0-9][a-z0-9_.-]{0,39}$/;

export function normalizeTicketTag(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, '-');
}

export function ticketTags(raw: readonly string[]) {
  return [
    ...new Set(
      raw.map(normalizeTicketTag).filter((tag) => ticketTagPattern.test(tag)),
    ),
  ].sort();
}

export class TicketCollaboration {
  constructor(
    private readonly access: GetAuthorizedTicket,
    private readonly permissions: HumanAccessPort,
    private readonly identities: HumanDirectoryPort,
    private readonly upstream: TicketCollaborationPort,
    private readonly states: Pick<TicketUpstreamPort, 'states'>,
    private readonly journal: TicketJournal,
    private readonly scope: MappingScope,
  ) {}

  async mentions(actor: string, ticketId: number) {
    await this.ticket(actor, ticketId);
    const records = await this.upstream.mentions(ticketId);
    const mappings = await this.access.presentationMappings([
      ...new Set(records.map(({ userId }) => userId)),
    ]);
    const ids = [...new Set(mappings.map(({ coreUserId }) => coreUserId))];
    const rows = this.identities.getIdentities
      ? await this.identities.getIdentities(ids)
      : await Promise.all(ids.map((id) => this.identities.getIdentity(id)));
    const identities = new Map(
      rows.flatMap((row) =>
        row &&
        ids.includes(row.userId) &&
        row.status === 'ACTIVE' &&
        isTicketEligibleRole(row.role)
          ? [[row.userId, row] as const]
          : [],
      ),
    );
    const byExternalId = new Map(
      mappings.map((mapping) => [
        mapping.zammadUserId,
        identities.get(mapping.coreUserId),
      ]),
    );
    await this.ticket(actor, ticketId);
    return {
      mentions: records.flatMap((row) => {
        const user = byExternalId.get(row.userId);
        return user
          ? [
              {
                mention_id: row.id,
                user: {
                  user_id: user.userId,
                  username: user.username,
                  display_name: user.displayName?.trim() || user.username,
                  role: user.role,
                },
                created_at: row.createdAt,
              },
            ]
          : [];
      }),
    };
  }

  async mention(
    operation: TicketActorOperation,
    ticketId: number,
    userId: string,
  ) {
    const actor = operation.actor;
    await this.writeTicket(actor, ticketId, 'ticket:work');
    if (actor === userId) throw new TicketOperationError('INVALID');

    const recipient = async () => {
      const target = await this.access.authorizeActor(userId);
      if (!target) throw new TicketOperationError('INVALID');
      const visible = await this.access.execute(userId, ticketId);
      if (visible.status !== 'allowed')
        throw new TicketOperationError('DENIED');
      return target.mapping.zammadUserId;
    };

    const externalId = await recipient();
    const verify = async (articleId?: number): Promise<JournalResult> => {
      const mention = (await this.upstream.mentions(ticketId)).find(
        (row) => row.userId === externalId,
      );
      if (!mention) throw new TicketOperationError('UNRESOLVED');
      return {
        ticketId,
        mentionId: mention.id,
        ...(articleId !== undefined ? { articleId } : {}),
        notification: { kind: 'mentioned', recipients: [externalId] },
        changes: [{ field: 'mentioned_user_id', after: userId }],
      };
    };

    const result = await this.run(
      operation,
      ticketId,
      'mentioned',
      { userId },
      async () => {
        await this.writeTicket(actor, ticketId, 'ticket:work');
        if ((await recipient()) !== externalId)
          throw new TicketOperationError('CONFLICT');
        const subscribed = (await this.upstream.mentions(ticketId)).some(
          (row) => row.userId === externalId,
        );
        return async (marker) =>
          verify(
            subscribed
              ? undefined
              : await this.upstream.mention(ticketId, externalId, marker),
          );
      },
      async () => {
        await this.writeTicket(actor, ticketId, 'ticket:work');
        if ((await recipient()) !== externalId)
          throw new TicketOperationError('CONFLICT');
        return verify();
      },
    );
    await this.ticket(actor, ticketId);
    return {
      ticket_id: ticketId,
      mention_id: result.mentionId,
      user_id: userId,
    };
  }

  async tags(actor: string, ticketId: number) {
    await this.ticket(actor, ticketId);
    const tags = ticketTags(await this.upstream.tags(ticketId));
    await this.ticket(actor, ticketId);
    return { tags };
  }

  async setTags(
    operation: TicketActorOperation,
    ticketId: number,
    requested: readonly string[],
  ) {
    const actor = operation.actor;
    const desired = ticketTags(requested);
    if (requested.length > 20 || desired.length !== requested.length)
      throw new TicketOperationError('INVALID');
    await this.writeTicket(actor, ticketId, 'ticket:work');
    const verify = async (): Promise<JournalResult> => {
      const current = ticketTags(await this.upstream.tags(ticketId));
      if (JSON.stringify(current) !== JSON.stringify(desired))
        throw new TicketOperationError('UNRESOLVED');
      return {
        ticketId,
        changes: [{ field: 'tags', after: JSON.stringify(current) }],
      };
    };
    await this.run(
      operation,
      ticketId,
      'tags_changed',
      { tags: desired },
      async () => {
        await this.writeTicket(actor, ticketId, 'ticket:work');
        const current = await this.upstream.tags(ticketId);
        const removals = current.filter(
          (tag) =>
            ticketTagPattern.test(normalizeTicketTag(tag)) &&
            !desired.includes(normalizeTicketTag(tag)),
        );
        const additions = desired.filter(
          (tag) => !current.some((raw) => normalizeTicketTag(raw) === tag),
        );
        return async () => {
          for (const tag of additions) {
            await this.writeTicket(actor, ticketId, 'ticket:work');
            await this.upstream.addTag(ticketId, tag);
          }
          for (const tag of removals) {
            await this.writeTicket(actor, ticketId, 'ticket:work');
            await this.upstream.removeTag(ticketId, tag);
          }
          return verify();
        };
      },
      async () => {
        await this.writeTicket(actor, ticketId, 'ticket:work');
        return verify();
      },
    );
    return this.tags(actor, ticketId);
  }

  async related(actor: string, ticketId: number) {
    await this.ticket(actor, ticketId);
    const links = await this.upstream.related(ticketId);
    const states = await this.states.states();
    const visible = new Map<number, ExternalTicket>();
    const ids = [...new Set(links.map(({ targetId }) => targetId))].filter(
      (id) => id !== ticketId,
    );
    for (let start = 0; start < ids.length; start += 8) {
      await Promise.all(
        ids.slice(start, start + 8).map(async (id) => {
          const target = await this.access.execute(actor, id);
          if (target.status === 'allowed') visible.set(id, target.ticket);
        }),
      );
    }
    await this.ticket(actor, ticketId);
    const names = new Map(
      Object.entries(states).map(([state, id]) => [id, state as TicketState]),
    );
    return {
      related_tickets: links.flatMap(({ targetId, type }) => {
        const ticket = visible.get(targetId);
        return ticket
          ? [
              {
                ticket_id: targetId,
                number: ticket.number,
                title: ticket.title,
                state: names.get(ticket.stateId) ?? null,
                link_type: type,
              },
            ]
          : [];
      }),
    };
  }

  async changeRelated(
    operation: TicketActorOperation,
    ticketId: number,
    targetId: number,
    type: RelatedTicketType | null,
  ) {
    const actor = operation.actor;
    if (ticketId === targetId) throw new TicketOperationError('INVALID');
    const authorize = async () => {
      await this.writeTicket(actor, ticketId, 'ticket:manage');
      return this.ticket(actor, targetId);
    };
    await authorize();
    const verify = async (): Promise<JournalResult> => {
      const links = (await this.upstream.related(ticketId)).filter(
        (row) => row.targetId === targetId,
      );
      if (
        type === null
          ? links.length > 0
          : !links.some((row) => row.type === type)
      )
        throw new TicketOperationError('UNRESOLVED');
      return {
        ticketId,
        changes: [
          {
            field: 'related_ticket_id',
            ...(type === null ? { before: targetId } : { after: targetId }),
          },
        ],
      };
    };
    await this.run(
      operation,
      ticketId,
      type === null ? 'related_ticket_removed' : 'related_ticket_added',
      { targetId, type },
      async () => {
        const target = await authorize();
        const current = (await this.upstream.related(ticketId)).filter(
          (row) => row.targetId === targetId,
        );
        return async () => {
          await authorize();
          if (type === null) {
            for (const kind of new Set(current.map((link) => link.type)))
              await this.upstream.removeRelated(ticketId, targetId, kind);
          } else if (!current.some((row) => row.type === type)) {
            await this.upstream.addRelated(
              ticketId,
              targetId,
              target.number,
              type,
            );
          }
          return verify();
        };
      },
      async () => {
        await authorize();
        return verify();
      },
    );
    await authorize();
    return this.related(actor, ticketId);
  }

  private async writeTicket(
    actor: string,
    ticketId: number,
    permission: PermissionCode,
  ) {
    if (
      !(await this.access.authorizeActor(actor)) ||
      !(await this.permissions.hasAllPermissions(actor, [permission]))
    )
      throw new TicketOperationError('DENIED');
    return this.ticket(actor, ticketId);
  }

  private async ticket(actor: string, id: number) {
    const result = await this.access.execute(actor, id);
    if (result.status !== 'allowed')
      throw new TicketOperationError('NOT_FOUND');
    return result.ticket;
  }

  private run(
    operation: TicketActorOperation,
    ticketId: number,
    action: string,
    payload: object,
    prepare: () => Promise<(marker: string) => Promise<JournalResult>>,
    recover: () => Promise<JournalResult>,
  ) {
    return this.journal.run(
      {
        ...operation,
        action,
        ticketId,
        payload,
        instance: this.scope.instanceKey,
        group: this.scope.approvedGroupId,
      },
      prepare,
      recover,
    );
  }
}

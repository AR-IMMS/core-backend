import type {
  HumanAccessPort,
  HumanDirectoryPort,
  PermissionCode,
} from '@modules/iam';
import {
  assetTypeCodeFromId,
  type AssetId,
  type AssetTopologyAssetQueries,
  type AssetTopologyBatchQueries,
  type AssetTopologyRackQueries,
} from '@modules/asset-topology';
import {
  isTicketEligibleRole,
  type MappingScope,
} from '../domain/identity-mapping';
import { GetAuthorizedTicket } from './get-authorized-ticket';
import {
  notificationFor,
  type TicketNotificationKind,
} from './ticket-notifications';
import {
  TicketJournal,
  TicketOperationError,
  type JournalResult,
  type TicketJournalStore,
  type TicketLinks,
  type TicketArchiveRecord,
  type TicketTimelinePosition,
} from './ticket-journal';
import type { ExternalTicket, TicketReadPort } from './ticket-read.port';
import type {
  TicketArticle,
  TicketChanges,
  TicketState,
  TicketUpstreamPort,
} from './ticket-upstream.port';
import type { TicketWorkflowLinksPort } from './ticket-workflow-links.port';
import type { IdentityMappingDirectory } from './identity-mapping-read.port';
import type { TicketCollaborationPort } from './ticket-collaboration.port';
import { ticketTags } from './ticket-collaboration';

export interface TicketActorOperation {
  readonly actor: string;
  readonly key: string;
}

export interface ManualTicketInput {
  readonly title: string;
  readonly description: string;
  readonly priority_id: number;
  readonly business_owner_user_id: string;
  readonly assignee_user_id: string;
  readonly incident_id?: string;
  readonly asset_ids?: readonly string[];
  readonly reconcile_ticket_id?: number;
}

export interface TicketListInput {
  readonly after: number;
  readonly page_size: number;
  readonly state?: TicketState;
  readonly priority_id?: number;
  readonly business_owner_user_id?: string;
  readonly assignee_user_id?: string;
  readonly search?: string;
  readonly tag?: string;
}

const emptyLinks: TicketLinks = {
  incidentId: null,
  assetIds: [],
  maintenanceIds: [],
};
const ownerOf = (ticket: ExternalTicket) =>
  ticket.businessOwner.kind === 'reference'
    ? ticket.businessOwner.externalUserId
    : null;

export class TicketWorkflow {
  constructor(
    private readonly authorization: GetAuthorizedTicket,
    private readonly iam: HumanAccessPort,
    private readonly upstream: TicketUpstreamPort,
    private readonly tickets: TicketReadPort,
    private readonly journal: TicketJournal,
    private readonly store: TicketJournalStore,
    private readonly assets: Pick<AssetTopologyAssetQueries, 'getAsset'>,
    private readonly scope: MappingScope,
    private readonly serviceUserId: number,
    private readonly integrations?: TicketWorkflowLinksPort,
    private readonly directory?: {
      identities: HumanDirectoryPort;
      candidates: IdentityMappingDirectory;
    },
    private readonly topology?: {
      assetBatch: AssetTopologyBatchQueries;
      racks: AssetTopologyRackQueries;
    },
    private readonly collaboration?: Pick<TicketCollaborationPort, 'tags'>,
  ) {}

  private async profiles(ids: readonly string[], includeInactive = false) {
    const directory = this.directory?.identities;
    const unique = [...new Set(ids)];
    const rows =
      !directory || !unique.length
        ? []
        : directory.getIdentities
          ? await directory.getIdentities(unique)
          : await Promise.all(unique.map((id) => directory.getIdentity(id)));
    return new Map(
      rows.flatMap((row) =>
        row &&
        unique.includes(row.userId) &&
        (includeInactive || row.status === 'ACTIVE') &&
        isTicketEligibleRole(row.role)
          ? [
              [
                row.userId,
                {
                  user_id: row.userId,
                  display_name: row.displayName?.trim() || row.username,
                  username: row.username,
                  role: row.role,
                },
              ] as const,
            ]
          : [],
      ),
    );
  }

  private identityMappings(ids: readonly (number | undefined | null)[]) {
    return this.authorization.presentationMappings([
      ...new Set(
        ids.filter(
          (id): id is number =>
            Number.isSafeInteger(id) &&
            Number(id) > 0 &&
            id !== this.serviceUserId,
        ),
      ),
    ]);
  }

  private loadAssets(ids: readonly string[]) {
    const unique = [...new Set(ids)] as AssetId[];
    return !unique.length
      ? Promise.resolve([])
      : this.topology
        ? this.topology.assetBatch.getAssets(unique)
        : Promise.all(unique.map((id) => this.assets.getAsset(id))).then(
            (rows) => rows.filter((row) => row !== null),
          );
  }

  async readModels(
    actor: string,
    tickets: readonly ExternalTicket[],
    isArchived = false,
  ) {
    if (!tickets.length) return [];
    const ids = tickets.map((ticket) => ticket.externalTicketId);
    const { instanceKey, approvedGroupId } = this.scope;
    const [
      states,
      candidates,
      receipts,
      contexts,
      canReadAssets,
      canReadIncidents,
    ] = await Promise.all([
      this.upstream.states(),
      this.identityMappings(
        tickets.flatMap((ticket) => [
          ownerOf(ticket),
          ticket.nativeOwnerId,
          ticket.createdBy,
        ]),
      ),
      this.store.creationReceipts?.(instanceKey, approvedGroupId, ids) ?? [],
      this.store.contextsFor?.(instanceKey, approvedGroupId, ids) ??
        new Map<number, TicketLinks>(),
      this.iam.hasAllPermissions(actor, ['asset:read']),
      this.iam.hasAllPermissions(actor, ['incident:read']),
    ]);
    const [activeProfiles, historicalProfiles, assets] = await Promise.all([
      this.profiles(candidates.map((row) => row.coreUserId)),
      this.profiles(
        [
          ...candidates.map((row) => row.coreUserId),
          ...receipts.map((receipt) => receipt.actor),
        ],
        true,
      ),
      this.loadAssets(
        canReadAssets
          ? [...contexts.values()].flatMap((links) => links.assetIds)
          : [],
      ),
    ]);
    const mapped = new Map(
      candidates.map((row) => [
        row.zammadUserId,
        activeProfiles.get(row.coreUserId),
      ]),
    );
    const historicalMapped = new Map(
      candidates.map((row) => [
        row.zammadUserId,
        historicalProfiles.get(row.coreUserId),
      ]),
    );
    const assetNames = new Map(
      assets.map((asset) => [String(asset.id), asset.name]),
    );
    const creation = new Map(
      [...receipts].reverse().map((row) => [row.result?.ticketId, row]),
    );
    const incidentIds = canReadIncidents
      ? [
          ...new Set(
            [...contexts.values()].flatMap((links) =>
              links.incidentId ? [links.incidentId] : [],
            ),
          ),
        ]
      : [];
    const visibleIncidents = new Set(
      (
        await Promise.all(
          incidentIds.map(async (id) =>
            (await this.incidentVisible(actor, id)) ? id : null,
          ),
        )
      ).filter((id) => id !== null),
    );
    return tickets.map((ticket) => {
      const links = contexts.get(ticket.externalTicketId);
      const owner = ownerOf(ticket);
      const creator = creation.get(ticket.externalTicketId);
      const names = (links?.assetIds ?? []).flatMap((id) => {
        const name = assetNames.get(id);
        return name ? [name] : [];
      });
      return {
        ticket,
        state: this.stateName(states, ticket.stateId),
        pending_until: ticket.pendingUntil ?? null,
        business_owner: owner === null ? null : (mapped.get(owner) ?? null),
        assignee: mapped.get(ticket.nativeOwnerId) ?? null,
        opened_by: creator
          ? (historicalProfiles.get(creator.actor) ?? null)
          : (historicalMapped.get(ticket.createdBy ?? 0) ?? null),
        asset_summary: { count: names.length, primary_name: names[0] ?? null },
        has_incident:
          !!links?.incidentId && visibleIncidents.has(links.incidentId),
        is_archived: isArchived,
      };
    });
  }

  async detail(actor: string, id: number) {
    const { ticket } = await this.resource(actor, id);
    const [[model], articles, tags] = await Promise.all([
      this.readModels(actor, [ticket]),
      this.upstream.articles(id),
      this.collaboration?.tags(id) ?? [],
    ]);
    await this.resource(actor, id);
    const initial = this.initialArticle(articles);
    return {
      ...model,
      description: initial?.text ?? null,
      tags: ticketTags(tags),
    };
  }

  private initialArticle(articles: readonly TicketArticle[]) {
    const first = articles[0];
    return first && (first.type === 'note' || !first.internal) ? first : null;
  }

  private stateName(states: Readonly<Record<TicketState, number>>, id: number) {
    return (
      (Object.keys(states) as TicketState[]).find(
        (state) => states[state] === id,
      ) ?? null
    );
  }

  private async incidentVisible(actor: string, id: string) {
    return this.integrations?.linkedIncidentVisible
      ? this.integrations.linkedIncidentVisible(actor, id)
      : ((await this.integrations?.confirmedIncident(actor, id)) ?? false);
  }

  async priorities(actor: string) {
    await this.readActor(actor);
    if (!this.upstream.priorities)
      throw new TicketOperationError('UNAVAILABLE');
    return this.upstream.priorities();
  }

  async stateCatalog(actorId: string) {
    await this.readActor(actorId);
    return this.upstream.states();
  }

  async responsibilityNames(actorId: string, ticketId: number) {
    const { ticket, businessOwnerStatus } = await this.resource(
      actorId,
      ticketId,
    );
    const [ownerName, assigneeName] = await Promise.all([
      this.responsibilityName(
        businessOwnerStatus === 'valid' ? ownerOf(ticket) : null,
      ),
      this.responsibilityName(ticket.nativeOwnerId),
    ]);
    return { business_owner_name: ownerName, assignee_name: assigneeName };
  }

  async eligibleUsers(
    actor: string,
    search: string,
    pageSize: number,
    after?: string,
  ) {
    const principal = await this.readActor(actor, ['ticket:manage']);
    if (
      principal.actor.role !== 'OPERATOR' &&
      principal.actor.role !== 'IT_ADMIN'
    )
      throw new TicketOperationError('DENIED');
    if (!this.directory) throw new TicketOperationError('UNAVAILABLE');
    const { candidates, identities } = this.directory;
    // Bound database and upstream work even when most mappings do not match.
    const rows = await candidates.listCandidates(after, 51);
    const matches = [];
    const query = search.toLowerCase().normalize('NFC');
    for (let offset = 0; offset < Math.min(rows.length, 50); offset += 5) {
      const batch = rows.slice(offset, offset + 5);
      const visible = await Promise.all(
        batch.map(async ({ id }) => {
          const profile = await identities.getIdentity(id);
          if (
            !profile ||
            profile.userId !== id ||
            profile.status !== 'ACTIVE' ||
            (profile.role !== 'OPERATOR' && profile.role !== 'TECHNICIAN') ||
            ![profile.username, profile.displayName].some((name) =>
              name?.toLowerCase().normalize('NFC').includes(query),
            )
          )
            return null;
          const current = await this.authorization.authorizeActor(id);
          if (!current || current.actor.role !== profile.role) return null;
          return {
            id,
            username: profile.username,
            display_name: profile.displayName,
            role: profile.role,
            status: 'ACTIVE' as const,
          };
        }),
      );
      for (const [index, item] of visible.entries()) {
        if (item) matches.push(item);
        if (matches.length === pageSize) {
          const position = offset + index;
          return {
            items: matches,
            next: position + 1 < rows.length ? rows[position].cursor : null,
          };
        }
      }
    }
    return {
      items: matches,
      next: rows.length === 51 ? rows[49].cursor : null,
    };
  }

  async archived(actor: string, after: number, pageSize: number) {
    const principal = await this.readActor(actor, ['ticket:manage']);
    if (
      principal.actor.role !== 'OPERATOR' &&
      principal.actor.role !== 'IT_ADMIN'
    )
      throw new TicketOperationError('DENIED');
    if (!this.store.archived) throw new TicketOperationError('UNAVAILABLE');
    const rows = await this.store.archived(
      this.scope.instanceKey,
      this.scope.approvedGroupId,
      after,
      pageSize + 1,
    );
    const items: { ticket: ExternalTicket; record: TicketArchiveRecord }[] = [];
    for (const record of rows.slice(0, pageSize)) {
      const result = await this.authorization.execute(actor, record.ticketId, {
        archivedOperator: true,
      });
      if (result.status === 'allowed')
        items.push({ ticket: result.ticket, record });
    }
    return {
      items,
      next: rows.length > pageSize ? rows[pageSize - 1].ticketId : null,
    };
  }

  async archive(
    operation: TicketActorOperation,
    ticketId: number,
    reason: string,
    active: boolean,
  ) {
    await this.archiveAccess(operation.actor, ticketId);
    const prepare = async () => {
      await this.archiveAccess(operation.actor, ticketId);
      if (!this.store.archive) throw new TicketOperationError('UNAVAILABLE');
      const existing = await this.store.archive(
        this.scope.instanceKey,
        this.scope.approvedGroupId,
        ticketId,
      );
      if (active ? existing?.active : !existing?.active)
        throw new TicketOperationError('CONFLICT');
      const now = new Date().toISOString();
      const version = (existing?.version ?? 0) + 1;
      const record: TicketArchiveRecord = active
        ? {
            instance: this.scope.instanceKey,
            group: this.scope.approvedGroupId,
            ticketId,
            archivedAt: now,
            archivedByUserId: operation.actor,
            archiveReason: reason,
            active,
            version,
          }
        : {
            ...existing,
            instance: this.scope.instanceKey,
            group: this.scope.approvedGroupId,
            ticketId,
            archivedAt: existing?.archivedAt ?? now,
            archivedByUserId: existing?.archivedByUserId ?? operation.actor,
            archiveReason: existing?.archiveReason ?? reason,
            active,
            version,
            restoredAt: now,
            restoredByUserId: operation.actor,
            restoreReason: reason,
          };
      return {
        ticketId,
        archive: record,
        changes: [
          { field: 'archived', before: !active, after: active },
          { field: 'reason', after: reason },
        ],
      };
    };
    const result = await this.journal.run(
      this.intent(
        operation,
        active ? 'archived' : 'restored',
        { reason },
        ticketId,
      ),
      async () => {
        const snapshot = await prepare();
        return () => Promise.resolve(snapshot);
      },
      prepare,
    );
    if (!result.archive) throw new TicketOperationError('UNAVAILABLE');
    return result.archive;
  }

  async evidenceAccess(actor: string, ticketId: number, write: boolean) {
    if (write) await this.actor(actor, ['ticket:work']);
    const archived = (
      await this.store.archive?.(
        this.scope.instanceKey,
        this.scope.approvedGroupId,
        ticketId,
      )
    )?.active;
    if (archived && !write) await this.readArchiveAccess(actor, ticketId);
    else return (await this.resource(actor, ticketId)).ticket;
  }

  private async readArchiveAccess(actor: string, ticketId: number) {
    const principal = await this.readActor(actor, ['ticket:manage']);
    if (
      principal.actor.role !== 'OPERATOR' &&
      principal.actor.role !== 'IT_ADMIN'
    )
      throw new TicketOperationError('DENIED');
    if (
      (
        await this.authorization.execute(actor, ticketId, {
          archivedOperator: true,
        })
      ).status !== 'allowed'
    )
      throw new TicketOperationError('NOT_FOUND');
  }

  private async archiveAccess(actor: string, ticketId: number) {
    await this.actor(actor, ['ticket:manage'], true);
    if (
      (
        await this.authorization.execute(actor, ticketId, {
          archivedOperator: true,
        })
      ).status !== 'allowed'
    )
      throw new TicketOperationError('NOT_FOUND');
  }

  create(operation: TicketActorOperation, input: ManualTicketInput) {
    return this.createFrom(operation, input, 'created');
  }

  async createReviewedDraft(
    operation: TicketActorOperation,
    input: Pick<
      ManualTicketInput,
      'priority_id' | 'business_owner_user_id' | 'assignee_user_id'
    > & { draft_id: string; revision: string },
  ) {
    await this.actor(operation.actor, ['ticket:create'], true);
    if (!this.integrations) throw new TicketOperationError('UNAVAILABLE');
    const draft = await this.integrations.reviewedDraft(
      operation.actor,
      input.draft_id,
      input.revision,
    );
    if (!draft) throw new TicketOperationError('INVALID');
    return this.createFrom(
      {
        ...operation,
        key: `reviewed-draft:${input.draft_id}:${input.revision}`,
      },
      {
        title: draft.title,
        description: draft.description,
        priority_id: input.priority_id,
        business_owner_user_id: input.business_owner_user_id,
        assignee_user_id: input.assignee_user_id,
        incident_id: draft.incidentId,
        asset_ids: draft.assetIds,
      },
      'created_from_reviewed_draft',
    );
  }

  private async createFrom(
    operation: TicketActorOperation,
    input: ManualTicketInput,
    action: string,
  ) {
    await this.actor(operation.actor, ['ticket:create'], true);
    const links = {
      incidentId: input.incident_id ?? null,
      assetIds: [...(input.asset_ids ?? [])].sort(),
      maintenanceIds: [],
    };
    const payload = {
      title: input.title,
      description: input.description,
      priority: input.priority_id,
      owner: input.business_owner_user_id,
      assignee: input.assignee_user_id,
      links,
    };
    const verifyCreation = async (
      ticketId: number,
      marker: string,
      owner: number,
      assignee: number,
      newState: number,
    ): Promise<JournalResult> => {
      const ticket = await this.readback(ticketId);
      if (
        ticket.title !== payload.title ||
        ticket.priorityId !== payload.priority ||
        ticket.stateId !== newState ||
        ownerOf(ticket) !== owner ||
        ticket.nativeOwnerId !== assignee
      )
        throw new TicketOperationError('UNRESOLVED');
      const articleId = await this.verifyArticle(
        ticketId,
        marker,
        payload.description,
      );
      return {
        ticketId,
        articleId,
        links,
        notification: notificationFor('created', ticket),
        changes: [
          { field: 'business_owner', after: owner },
          { field: 'assignee', after: assignee },
          { field: 'state_id', after: newState },
          { field: 'priority_id', after: payload.priority },
          ...this.linkAudit(emptyLinks, links),
        ],
      };
    };
    const recoverId = input.reconcile_ticket_id;
    const result = await this.journal.run(
      {
        ...this.intent(operation, action, payload),
        reconcileOnly: recoverId !== undefined,
      },
      async () => {
        const owner = await this.target(payload.owner);
        const assignee = await this.target(payload.assignee);
        const states = await this.upstream.states();
        await this.priority(input.priority_id);
        await this.validateLinks(operation.actor, links);
        await this.actor(operation.actor, ['ticket:create'], true);
        return async (marker) => {
          const ticketId = await this.upstream.create({
            title: payload.title,
            body: payload.description,
            priorityId: payload.priority,
            stateId: states.NEW,
            ownerId: owner,
            assigneeId: assignee,
            marker,
          });
          return verifyCreation(ticketId, marker, owner, assignee, states.NEW);
        };
      },
      recoverId === undefined
        ? undefined
        : async (marker) => {
            await this.resource(operation.actor, recoverId);
            const [owner, assignee, states] = await Promise.all([
              this.target(payload.owner),
              this.target(payload.assignee),
              this.upstream.states(),
            ]);
            await this.validateLinks(operation.actor, links);
            return verifyCreation(
              recoverId,
              marker,
              owner,
              assignee,
              states.NEW,
            );
          },
    );
    if (links.incidentId && this.integrations?.attachTicket) {
      await this.integrations.attachTicket(links.incidentId, result.ticketId, {
        type: 'user',
        id: operation.actor,
      });
    }
    return (await this.resource(operation.actor, result.ticketId)).ticket;
  }

  async list(actorId: string, input: TicketListInput) {
    const { actor, mapping } = await this.readActor(actorId);
    const stateId = input.state
      ? (await this.upstream.states())[input.state]
      : undefined;
    const ownerId = input.business_owner_user_id
      ? await this.optionalTarget(input.business_owner_user_id)
      : undefined;
    const assigneeId = input.assignee_user_id
      ? await this.optionalTarget(input.assignee_user_id)
      : undefined;
    if (ownerId === null || assigneeId === null)
      return { tickets: [], next: null };
    let assetTicketIds: number[] = [];
    if (
      input.search &&
      this.topology?.assetBatch.searchAssetIdsByName &&
      this.store.ticketIdsForAssets &&
      (await this.iam.hasAllPermissions(actorId, ['asset:read']))
    ) {
      const matchedAssetIds =
        await this.topology.assetBatch.searchAssetIdsByName(input.search, 50);
      if (matchedAssetIds.length > 0) {
        assetTicketIds = [
          ...(await this.store.ticketIdsForAssets(
            this.scope.instanceKey,
            this.scope.approvedGroupId,
            matchedAssetIds,
            input.after,
            200,
          )),
        ].sort((a, b) => a - b);
      }
    }
    const assetMatchedIds = new Set(assetTicketIds);
    const tickets: ExternalTicket[] = [];
    let after = input.after;
    let upstreamExhausted = false;
    const batch = Math.min(25, input.page_size + 1);
    for (;;) {
      const upstreamIds = upstreamExhausted
        ? []
        : await this.upstream.search({
            after,
            limit: batch,
            stateId,
            priorityId: input.priority_id,
            ownerId,
            assigneeId,
            visibleTo:
              actor.role === 'TECHNICIAN' && mapping
                ? mapping.zammadUserId
                : undefined,
            search: input.search,
          });
      if (upstreamIds.length < batch) upstreamExhausted = true;
      const pendingAssetIds = assetTicketIds.filter((id) => id > after);
      const ids =
        pendingAssetIds.length > 0
          ? [...new Set([...upstreamIds, ...pendingAssetIds])]
              .sort((a, b) => a - b)
              .slice(0, batch)
          : upstreamIds;
      for (const id of ids) {
        const result = await this.authorization.execute(actorId, id);
        if (result.status !== 'allowed') continue;
        const { ticket } = result;
        if (
          (stateId !== undefined && ticket.stateId !== stateId) ||
          (input.priority_id !== undefined &&
            ticket.priorityId !== input.priority_id) ||
          (ownerId !== undefined && ownerOf(ticket) !== ownerId) ||
          (assigneeId !== undefined && ticket.nativeOwnerId !== assigneeId) ||
          (input.search &&
            !assetMatchedIds.has(ticket.externalTicketId) &&
            !ticket.title.toLowerCase().includes(input.search.toLowerCase()) &&
            !(
              /^#?\d+$/.test(input.search) &&
              ticket.number.includes(input.search.replace(/^#/, ''))
            ))
        )
          continue;
        if (input.tag) {
          if (!this.collaboration)
            throw new TicketOperationError('UNAVAILABLE');
          if (
            !ticketTags(await this.collaboration.tags(id)).includes(input.tag)
          )
            continue;
        }
        if (tickets.length === input.page_size)
          return {
            tickets,
            next: tickets[tickets.length - 1].externalTicketId,
          };
        tickets.push(ticket);
      }
      const moreAssetIds = pendingAssetIds.some(
        (id) => ids.length > 0 && id > ids[ids.length - 1],
      );
      if (
        (upstreamExhausted && !moreAssetIds) ||
        (ids.length < batch && upstreamExhausted)
      )
        return { tickets, next: null };
      if (!ids.length) return { tickets, next: null };
      const next = ids[ids.length - 1];
      if (next <= after) throw new TicketOperationError('UNAVAILABLE');
      after = next;
    }
  }

  async summary(actorId: string) {
    const { actor, mapping } = await this.readActor(actorId);
    const states = await this.upstream.states();
    const counts = {
      all_active: 0,
      new: 0,
      open: 0,
      pending: 0,
      closed: 0,
      archived: 0,
      assigned_to_me: 0,
      owned_by_me: 0,
    };
    let after: number | null = 0;
    while (after !== null) {
      const page = await this.list(actorId, { after, page_size: 25 });
      for (const ticket of page.tickets) {
        counts.all_active++;
        const name = this.stateName(states, ticket.stateId);
        if (name === 'NEW') counts.new++;
        if (name === 'OPEN') counts.open++;
        if (name === 'PENDING') counts.pending++;
        if (name === 'CLOSED') counts.closed++;
        if (mapping && ticket.nativeOwnerId === mapping.zammadUserId)
          counts.assigned_to_me++;
        if (mapping && ownerOf(ticket) === mapping.zammadUserId)
          counts.owned_by_me++;
      }
      after = page.next;
    }
    if (
      (actor.role === 'OPERATOR' || actor.role === 'IT_ADMIN') &&
      (await this.iam.hasAllPermissions(actorId, ['ticket:manage']))
    ) {
      let cursor: number | null = 0;
      while (cursor !== null) {
        const page = await this.archived(actorId, cursor, 25);
        counts.archived += page.items.length;
        cursor = page.next;
      }
    }
    return counts;
  }

  async timeline(
    actor: string,
    ticketId: number,
    position: TicketTimelinePosition | null,
    limit: number,
  ) {
    const canReadArchive = await this.iam.hasAllPermissions(actor, [
      'ticket:manage',
    ]);
    await this.resource(actor, ticketId, canReadArchive);
    if (!this.store.timelineReceipts)
      throw new TicketOperationError('UNAVAILABLE');
    const [receipts, states] = await Promise.all([
      this.store.timelineReceipts(
        this.scope.instanceKey,
        this.scope.approvedGroupId,
        ticketId,
        position,
        limit + 1,
      ),
      this.upstream.states(),
    ]);
    const page = receipts.slice(0, limit);
    const responsibilityIds = page.flatMap((receipt) =>
      (receipt.result?.changes ?? []).flatMap(({ field, before, after }) =>
        field === 'business_owner' || field === 'assignee'
          ? [before, after].filter(
              (value): value is number => typeof value === 'number',
            )
          : [],
      ),
    );
    const [mappings, canReadAssets, canReadIncident, canReadMaintenance] =
      await Promise.all([
        this.identityMappings(responsibilityIds),
        this.iam.hasAllPermissions(actor, ['asset:read']),
        this.iam.hasAllPermissions(actor, ['incident:read']),
        this.iam.hasAllPermissions(actor, ['maintenance:read']),
      ]);
    const identities = await this.profiles(
      [
        ...page.map((receipt) => receipt.actor),
        ...mappings.map((mapping) => mapping.coreUserId),
      ],
      true,
    );
    const names = new Map(
      mappings.map(
        (mapping) =>
          [
            mapping.zammadUserId,
            identities.get(mapping.coreUserId)?.display_name,
          ] as const,
      ),
    );
    const linkVisibility: Readonly<Record<string, boolean>> = {
      asset_ids: canReadAssets,
      incident_id: canReadIncident,
      maintenance_activity_ids: canReadMaintenance,
    };
    await this.resource(actor, ticketId, canReadArchive);
    const last = page.at(-1);
    return {
      entries: page.map((receipt) => {
        const changes = receipt.result?.changes ?? [];
        const note = changes.find(({ field }) =>
          ['closure_outcome', 'reopen_reason', 'reason'].includes(field),
        )?.after;
        const action =
          receipt.action === 'progressed'
            ? 'status_changed'
            : receipt.action === 'created_from_reviewed_draft'
              ? 'created'
              : ['information_changed', 'tags_changed'].includes(receipt.action)
                ? 'updated'
                : [
                      'maintenance_linked',
                      'related_ticket_added',
                      'related_ticket_removed',
                    ].includes(receipt.action)
                  ? 'links_changed'
                  : receipt.action;
        return {
          id: receipt.eventId,
          action,
          occurred_at: receipt.occurredAt,
          actor: identities.get(receipt.actor) ?? null,
          changes: changes.flatMap(({ field, before, after }) => {
            if (field === 'state_id')
              return [
                {
                  field: 'state',
                  from:
                    typeof before === 'number'
                      ? this.stateName(states, before)
                      : null,
                  to:
                    typeof after === 'number'
                      ? this.stateName(states, after)
                      : null,
                },
              ];
            if (field === 'business_owner' || field === 'assignee') {
              return [
                {
                  field,
                  from:
                    typeof before === 'number'
                      ? (names.get(before) ?? null)
                      : null,
                  to:
                    typeof after === 'number'
                      ? (names.get(after) ?? null)
                      : null,
                },
              ];
            }
            // Current permissions allow the change marker. Historical cross-module IDs remain private.
            if (field === 'related_ticket_id' || linkVisibility[field] === true)
              return [{ field, from: null, to: null }];
            return ['title', 'priority_id', 'archived', 'tags'].includes(field)
              ? [{ field, from: before ?? null, to: after ?? null }]
              : [];
          }),
          note: typeof note === 'string' ? note : null,
        };
      }),
      next:
        last && receipts.length > limit
          ? { occurredAt: last.occurredAt, eventId: last.eventId }
          : null,
    };
  }

  async responsibilities(
    operation: TicketActorOperation,
    ticketId: number,
    input: {
      business_owner_user_id?: string;
      assignee_user_id?: string;
    },
  ) {
    const payload = {
      owner: input.business_owner_user_id,
      assignee: input.assignee_user_id,
    };
    return this.change(
      operation,
      ticketId,
      'responsibilities_changed',
      payload,
      ['ticket:manage'],
      true,
      async (before) => {
        const owner =
          payload.owner === undefined
            ? undefined
            : await this.target(payload.owner);
        const assignee =
          payload.assignee === undefined
            ? undefined
            : await this.target(payload.assignee);
        return {
          update: { arimms_business_owner: owner, owner_id: assignee },
          verify: (after) =>
            (owner === undefined
              ? JSON.stringify(after.businessOwner) ===
                JSON.stringify(before.businessOwner)
              : ownerOf(after) === owner) &&
            after.nativeOwnerId === (assignee ?? before.nativeOwnerId),
          changes: [
            ...(owner === undefined
              ? []
              : [
                  {
                    field: 'business_owner',
                    before: ownerOf(before),
                    after: owner,
                  },
                ]),
            ...(assignee === undefined
              ? []
              : [
                  {
                    field: 'assignee',
                    before: before.nativeOwnerId,
                    after: assignee,
                  },
                ]),
          ],
        };
      },
    );
  }

  updateInformation(
    operation: TicketActorOperation,
    ticketId: number,
    input: { title?: string; priority_id?: number },
  ) {
    const payload = { title: input.title, priority_id: input.priority_id };
    return this.change(
      operation,
      ticketId,
      'information_changed',
      payload,
      ['ticket:manage'],
      true,
      async (before) => {
        if (payload.priority_id !== undefined)
          await this.priority(payload.priority_id);
        return {
          update: payload,
          verify: (after) =>
            after.title === (payload.title ?? before.title) &&
            after.priorityId === (payload.priority_id ?? before.priorityId),
          changes: [
            ...(payload.title === undefined
              ? []
              : [
                  {
                    field: 'title',
                    before: before.title,
                    after: payload.title,
                  },
                ]),
            ...(payload.priority_id === undefined
              ? []
              : [
                  {
                    field: 'priority_id',
                    before: before.priorityId,
                    after: payload.priority_id,
                  },
                ]),
          ],
        };
      },
    );
  }

  transition(
    operation: TicketActorOperation,
    ticketId: number,
    input: { state: 'OPEN' | 'PENDING'; pending_until?: string },
  ) {
    const pending = input.pending_until;
    const minutes =
      pending === undefined
        ? undefined
        : Math.floor(Date.parse(pending) / 60_000) * 60_000;
    if (minutes !== undefined && !Number.isFinite(minutes))
      throw new TicketOperationError('INVALID');
    return this.lifecycle(
      operation,
      ticketId,
      'progressed',
      input.state,
      minutes === undefined ? undefined : new Date(minutes).toISOString(),
      undefined,
    );
  }

  close(operation: TicketActorOperation, ticketId: number, outcome: string) {
    return this.lifecycle(
      operation,
      ticketId,
      'closed',
      'CLOSED',
      undefined,
      outcome,
    );
  }

  reopen(operation: TicketActorOperation, ticketId: number, reason: string) {
    return this.lifecycle(
      operation,
      ticketId,
      'reopened',
      'OPEN',
      undefined,
      reason,
    );
  }

  private lifecycle(
    operation: TicketActorOperation,
    ticketId: number,
    action: 'closed' | 'reopened' | 'progressed',
    target: TicketState,
    pendingUntil?: string,
    reason?: string,
  ) {
    const permission =
      action === 'closed'
        ? 'ticket:close'
        : action === 'reopened'
          ? 'ticket:manage'
          : 'ticket:work';
    const payload = { target, pendingUntil, reason };
    return this.change(
      operation,
      ticketId,
      action,
      payload,
      [permission],
      false,
      async (before, actor, validOwner) => {
        const states = await this.upstream.states();
        const currentOwner =
          validOwner && ownerOf(before) === actor.mapping.zammadUserId;
        if (action === 'closed' && !currentOwner)
          throw new TicketOperationError('DENIED');
        if (action === 'closed' && !reason?.trim())
          throw new TicketOperationError('INVALID');
        if (
          action === 'reopened' &&
          !currentOwner &&
          actor.actor.role !== 'OPERATOR'
        )
          throw new TicketOperationError('DENIED');
        const valid =
          action === 'closed'
            ? before.stateId === states.OPEN ||
              before.stateId === states.PENDING
            : action === 'reopened'
              ? before.stateId === states.CLOSED
              : target === 'PENDING'
                ? before.stateId === states.OPEN
                : before.stateId === states.NEW ||
                  before.stateId === states.PENDING;
        if (!valid) throw new TicketOperationError('CONFLICT');
        if (
          (target === 'PENDING') !== (pendingUntil !== undefined) ||
          (pendingUntil !== undefined && Date.parse(pendingUntil) <= Date.now())
        )
          throw new TicketOperationError('INVALID');
        return {
          update: {
            state_id: states[target],
            ...(pendingUntil
              ? { pending_time: pendingUntil }
              : action === 'closed'
                ? { pending_time: null }
                : {}),
          },
          verify: (after) =>
            after.stateId === states[target] &&
            (action !== 'closed' || !after.pendingUntil) &&
            (!pendingUntil ||
              (!!after.pendingUntil &&
                Math.abs(
                  Date.parse(after.pendingUntil) - Date.parse(pendingUntil),
                ) < 1000)),
          changes: [
            {
              field: 'state_id',
              before: before.stateId,
              after: states[target],
            },
            ...(reason
              ? [
                  {
                    field:
                      action === 'closed' ? 'closure_outcome' : 'reopen_reason',
                    after: reason,
                  },
                ]
              : []),
          ],
        };
      },
    );
  }

  async articlePage(
    actorId: string,
    ticketId: number,
    after: number,
    limit: number,
  ) {
    await this.resource(actorId, ticketId);
    const all = await this.upstream.articles(ticketId);
    const initial = this.initialArticle(all);
    const articles = all.filter(
      (article) =>
        article.id > after && (article.type === 'note' || !article.internal),
    );
    const page = articles.slice(0, limit);
    const [receipts, mappings] = await Promise.all([
      this.store.articleReceipts?.(
        this.scope.instanceKey,
        this.scope.approvedGroupId,
        ticketId,
        page.map(({ id }) => id),
      ) ?? [],
      this.identityMappings(page.map(({ createdBy }) => createdBy)),
    ]);
    const profiles = await this.profiles(
      [
        ...receipts.map((row) => row.actor),
        ...mappings.map((row) => row.coreUserId),
      ],
      true,
    );
    const native = new Map(
      mappings.map((row) => [row.zammadUserId, row.coreUserId]),
    );
    const journal = new Map(
      receipts.map((row) => [row.result?.articleId, row.actor]),
    );
    await this.resource(actorId, ticketId);
    return {
      articles: page.map((article) => ({
        ...article,
        isInitialDescription: article.id === initial?.id,
        author:
          profiles.get(
            journal.get(article.id) ?? native.get(article.createdBy) ?? '',
          ) ?? null,
      })),
      next: articles.length > limit ? articles[limit - 1].id : null,
    };
  }

  async appendArticle(
    operation: TicketActorOperation,
    ticketId: number,
    body: string,
  ) {
    await this.actor(operation.actor, ['ticket:work']);
    const initial = await this.resource(operation.actor, ticketId);
    const finishArticle = async (
      ticket: ExternalTicket,
      marker: string,
      id?: number,
    ): Promise<JournalResult> => {
      const articleId = await this.verifyArticle(ticketId, marker, body, id);
      return {
        ticketId,
        articleId,
        notification: notificationFor('article_added', ticket),
        changes: [{ field: 'article_id', after: articleId }],
      };
    };
    const result = await this.journal.run(
      this.intent(operation, 'article_added', { body }, ticketId),
      async () => {
        await this.actor(operation.actor, ['ticket:work']);
        const { ticket } = await this.resource(operation.actor, ticketId);
        return async (marker) => {
          const articleId = await this.upstream.append(ticketId, body, marker);
          return finishArticle(ticket, marker, articleId);
        };
      },
      (marker) => finishArticle(initial.ticket, marker),
    );
    await this.resource(operation.actor, ticketId);
    return result;
  }

  async getLinks(actor: string, ticketId: number, includeSummaries = true) {
    await this.resource(actor, ticketId);
    const links =
      (await this.store.links(
        this.scope.instanceKey,
        this.scope.approvedGroupId,
        ticketId,
      )) ?? emptyLinks;
    const [canReadAssets, canReadIncident, canReadMaintenance] =
      await Promise.all([
        this.iam.hasAllPermissions(actor, ['asset:read']),
        this.iam.hasAllPermissions(actor, ['incident:read']),
        this.iam.hasAllPermissions(actor, ['maintenance:read']),
      ]);
    const assetRows = await this.loadAssets(
      canReadAssets ? links.assetIds : [],
    );
    const rackIds = [
      ...new Set(
        (includeSummaries ? assetRows : []).flatMap((asset) =>
          asset.currentPlacement ? [asset.currentPlacement.rackId] : [],
        ),
      ),
    ];
    const racks = new Map(
      await Promise.all(
        rackIds.map(
          async (id) => [id, await this.topology?.racks.getRack(id)] as const,
        ),
      ),
    );
    const assets = (includeSummaries ? assetRows : []).map((asset) => ({
      id: asset.id,
      name: asset.name,
      asset_type: assetTypeCodeFromId(asset.assetTypeId),
      lifecycle_state: asset.lifecycleState,
      rack_label: asset.currentPlacement
        ? (racks.get(asset.currentPlacement.rackId)?.name ?? null)
        : null,
      u_slot: asset.currentPlacement
        ? 'U' + asset.currentPlacement.uPosition
        : null,
    }));
    const requestedIncident = canReadIncident ? links.incidentId : null;
    const incident =
      requestedIncident && includeSummaries
        ? ((await this.integrations?.linkedIncidentSummary?.(
            actor,
            requestedIncident,
          )) ?? null)
        : null;
    const incidentId =
      requestedIncident &&
      (incident ||
        ((!includeSummaries || !this.integrations?.linkedIncidentSummary) &&
          (await this.incidentVisible(actor, requestedIncident))))
        ? requestedIncident
        : null;
    const upstreamIds = canReadMaintenance
      ? ((await this.integrations?.listMaintenanceActivityIds?.(ticketId)) ??
        [])
      : [];
    const ids = canReadMaintenance
      ? [...new Set([...links.maintenanceIds, ...upstreamIds])].sort()
      : [];
    const resolved = await Promise.all(
      ids.map(async (id) => {
        if (
          !includeSummaries ||
          !this.integrations?.maintenanceActivitySummary
        ) {
          const visible = await this.integrations?.maintenanceActivity(
            actor,
            id,
            ticketId,
          );
          return visible ? { id, summary: null } : null;
        }
        const summary = await this.integrations.maintenanceActivitySummary(
          actor,
          id,
          ticketId,
        );
        return summary ? { id, summary } : null;
      }),
    );
    await this.resource(actor, ticketId);
    return {
      assetIds: assetRows.map(({ id }) => id),
      incidentId,
      maintenanceIds: resolved.flatMap((item) => (item ? [item.id] : [])),
      assets,
      incident,
      maintenanceActivities: resolved.flatMap((item) =>
        item?.summary ? [item.summary] : [],
      ),
    };
  }

  async setLinks(
    operation: TicketActorOperation,
    ticketId: number,
    links: {
      incidentId?: string | null;
      assetIds?: readonly string[];
    },
  ) {
    await this.actor(operation.actor, ['ticket:manage'], true);
    await this.resource(operation.actor, ticketId);
    const payload = {
      incidentId: links.incidentId,
      assetIds: links.assetIds ? [...links.assetIds].sort() : undefined,
    };
    await this.journal.run(
      this.intent(operation, 'links_changed', payload, ticketId),
      async () => {
        const before =
          (await this.store.links(
            this.scope.instanceKey,
            this.scope.approvedGroupId,
            ticketId,
          )) ?? emptyLinks;
        const after = {
          incidentId:
            payload.incidentId === undefined
              ? before.incidentId
              : payload.incidentId,
          assetIds: payload.assetIds ?? before.assetIds,
          maintenanceIds: before.maintenanceIds,
        };
        await this.validateLinks(
          operation.actor,
          after,
          payload.incidentId !== undefined,
          payload.assetIds !== undefined,
        );
        await this.actor(operation.actor, ['ticket:manage'], true);
        await this.resource(operation.actor, ticketId);
        return () =>
          Promise.resolve({
            ticketId,
            links: after,
            changes: this.linkAudit(before, after),
          });
      },
    );
    const { assetIds, incidentId, maintenanceIds } = await this.getLinks(
      operation.actor,
      ticketId,
      false,
    );
    return { assetIds, incidentId, maintenanceIds };
  }

  /** Future Maintenance workflow callers must supply an owning-module contract. */
  async linkMaintenanceActivity(
    operation: TicketActorOperation,
    ticketId: number,
    activityId: string,
  ) {
    await this.actor(operation.actor, ['ticket:manage'], true);
    await this.resource(operation.actor, ticketId);
    const integrations = this.integrations;
    if (!integrations) throw new TicketOperationError('UNAVAILABLE');
    await this.journal.run(
      this.intent(operation, 'maintenance_linked', { activityId }, ticketId),
      async () => {
        if (
          !(await integrations.maintenanceActivity(
            operation.actor,
            activityId,
            ticketId,
          ))
        )
          throw new TicketOperationError('INVALID');
        const before =
          (await this.store.links(
            this.scope.instanceKey,
            this.scope.approvedGroupId,
            ticketId,
          )) ?? emptyLinks;
        const maintenanceIds = [
          ...new Set([...before.maintenanceIds, activityId]),
        ].sort();
        if (maintenanceIds.length > 20)
          throw new TicketOperationError('INVALID');
        await this.actor(operation.actor, ['ticket:manage'], true);
        await this.resource(operation.actor, ticketId);
        return () =>
          Promise.resolve({
            ticketId,
            links: { ...before, maintenanceIds },
            changes: [
              {
                field: 'maintenance_activity_ids',
                before: JSON.stringify(before.maintenanceIds),
                after: JSON.stringify(maintenanceIds),
              },
            ],
          });
      },
    );
    const { assetIds, incidentId, maintenanceIds } = await this.getLinks(
      operation.actor,
      ticketId,
      false,
    );
    return { assetIds, incidentId, maintenanceIds };
  }

  private async change(
    operation: TicketActorOperation,
    ticketId: number,
    action: TicketNotificationKind,
    payload: object,
    permissions: readonly PermissionCode[],
    operatorOnly: boolean,
    prepare: (
      before: ExternalTicket,
      principal: Awaited<ReturnType<TicketWorkflow['actor']>>,
      validOwner: boolean,
    ) => Promise<{
      update: TicketChanges;
      verify: (after: ExternalTicket) => boolean;
      changes: JournalResult['changes'];
    }>,
  ) {
    await this.actor(operation.actor, permissions, operatorOnly);
    await this.resource(operation.actor, ticketId);
    await this.journal.run(
      this.intent(operation, action, payload, ticketId),
      async () => {
        const principal = await this.actor(
          operation.actor,
          permissions,
          operatorOnly,
        );
        const initial = await this.resource(operation.actor, ticketId);
        const prepared = await prepare(
          initial.ticket,
          principal,
          initial.businessOwnerStatus === 'valid',
        );
        const latestActor = await this.actor(
          operation.actor,
          permissions,
          operatorOnly,
        );
        const latest = await this.resource(operation.actor, ticketId);
        if (
          latestActor.actor.role !== principal.actor.role ||
          latestActor.mapping.zammadUserId !== principal.mapping.zammadUserId ||
          latest.businessOwnerStatus !== initial.businessOwnerStatus ||
          JSON.stringify(latest.ticket) !== JSON.stringify(initial.ticket)
        )
          throw new TicketOperationError('CONFLICT');

        return async () => {
          await this.upstream.update(ticketId, prepared.update);
          const after = await this.readback(ticketId);
          if (
            !prepared.verify(after) ||
            (prepared.update.state_id === undefined &&
              after.stateId !== latest.ticket.stateId) ||
            (prepared.update.owner_id === undefined &&
              after.nativeOwnerId !== latest.ticket.nativeOwnerId) ||
            (prepared.update.arimms_business_owner === undefined &&
              JSON.stringify(after.businessOwner) !==
                JSON.stringify(latest.ticket.businessOwner))
          )
            throw new TicketOperationError('UNRESOLVED');
          return {
            ticketId,
            changes: prepared.changes,
            ...(prepared.changes.some(
              (change) => change.before !== change.after,
            )
              ? { notification: notificationFor(action, after) }
              : {}),
          };
        };
      },
    );
    return (await this.resource(operation.actor, ticketId)).ticket;
  }

  private async readActor(
    id: string,
    permissions: readonly PermissionCode[] = [],
    oversightAllowed = true,
  ) {
    const result = await this.authorization.authorizeReadActor(id);
    if (
      !result ||
      (!oversightAllowed && result.readOnlyOversight) ||
      (permissions.length &&
        !(await this.iam.hasAllPermissions(id, permissions)))
    )
      throw new TicketOperationError('DENIED');
    return result;
  }

  private async actor(
    id: string,
    permissions: readonly PermissionCode[] = [],
    operatorOnly = false,
  ) {
    const result = await this.authorization.authorizeActor(id);
    if (
      !result ||
      (operatorOnly && result.actor.role !== 'OPERATOR') ||
      (permissions.length &&
        !(await this.iam.hasAllPermissions(id, permissions)))
    )
      throw new TicketOperationError('DENIED');
    return result;
  }

  private async resource(
    actor: string,
    ticketId: number,
    archivedOperator = false,
  ) {
    const result = await (archivedOperator
      ? this.authorization.execute(actor, ticketId, { archivedOperator: true })
      : this.authorization.execute(actor, ticketId));
    if (result.status !== 'allowed')
      throw new TicketOperationError('NOT_FOUND');
    return result;
  }

  private async responsibilityName(externalId: number | null) {
    if (externalId === null || !this.directory) return null;
    const mapping = await this.authorization.resolveActiveMapping(externalId);
    if (!mapping) return null;
    const profile = await this.directory.identities.getIdentity(
      mapping.coreUserId,
    );
    if (
      profile?.userId !== mapping.coreUserId ||
      profile.status !== 'ACTIVE' ||
      !isTicketEligibleRole(profile.role)
    )
      return null;
    return profile.displayName?.trim() || profile.username.trim() || null;
  }

  private async optionalTarget(id: string) {
    return (
      (await this.authorization.authorizeActor(id))?.mapping.zammadUserId ??
      null
    );
  }

  private async target(id: string) {
    const result = await this.optionalTarget(id);
    if (!result) throw new TicketOperationError('INVALID');
    return result;
  }

  private async priority(id: number) {
    if (!(await this.upstream.priorityAvailable(id)))
      throw new TicketOperationError('INVALID');
  }

  private async readback(id: number) {
    const ticket = await this.tickets.getTicket(id);
    if (
      !ticket ||
      ticket.externalTicketId !== id ||
      ticket.groupId !== this.scope.approvedGroupId
    )
      throw new TicketOperationError('UNRESOLVED');
    return ticket;
  }

  private async verifyArticle(
    ticketId: number,
    marker: string,
    body: string,
    articleId?: number,
  ) {
    const matching = (await this.upstream.articles(ticketId)).filter(
      (article) =>
        article.subject === `AR-IMMS operation ${marker}` &&
        article.internal &&
        article.type === 'note' &&
        article.createdBy === this.serviceUserId &&
        article.text === body,
    );
    if (matching.length !== 1) throw new TicketOperationError('UNRESOLVED');
    if (articleId !== undefined && matching[0].id !== articleId)
      throw new TicketOperationError('UNRESOLVED');
    return matching[0].id;
  }

  private async validateLinks(
    actor: string,
    links: TicketLinks,
    validateIncident = true,
    validateAssets = true,
  ) {
    if (validateIncident && links.incidentId && !this.integrations)
      throw new TicketOperationError('UNAVAILABLE');
    if (
      validateIncident &&
      links.incidentId &&
      !(await this.integrations?.confirmedIncident(actor, links.incidentId))
    )
      throw new TicketOperationError('INVALID');
    if (!validateAssets || !links.assetIds.length) return;
    if (!(await this.iam.hasAllPermissions(actor, ['asset:read'])))
      throw new TicketOperationError('DENIED');
    for (const id of links.assetIds) {
      const asset = await this.assets.getAsset(id as AssetId);
      if (!asset || asset.lifecycleState === 'RETIRED')
        throw new TicketOperationError('INVALID');
    }
  }

  private linkAudit(before: TicketLinks, after: TicketLinks) {
    return [
      {
        field: 'incident_id',
        before: before.incidentId,
        after: after.incidentId,
      },
      {
        field: 'asset_ids',
        before: JSON.stringify(before.assetIds),
        after: JSON.stringify(after.assetIds),
      },
    ];
  }

  private intent(
    operation: TicketActorOperation,
    action: string,
    payload: object,
    ticketId?: number,
  ) {
    return {
      ...operation,
      action,
      payload,
      ticketId,
      instance: this.scope.instanceKey,
      group: this.scope.approvedGroupId,
    };
  }
}

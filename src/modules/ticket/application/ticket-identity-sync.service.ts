import { randomUUID } from 'node:crypto';
import type {
  HumanDirectoryPort,
  RoleCode,
  UserLifecycleChangedStatus,
} from '@modules/iam';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION,
  type AuditFact,
  type OutboxWriterPort,
  type UnitOfWorkPort,
} from '@platform/events';
import {
  TICKET_ELIGIBLE_ROLES,
  isTicketEligibleRole,
  validateCoreUserId,
  validateMappingScope,
  type IdentityMapping,
  type MappingScope,
} from '../domain/identity-mapping';
import type { IdentityMappingSyncPort } from './identity-mapping-sync.port';
import type { ZammadAgentProvisioningPort } from './zammad-agent-provisioning.port';

export interface TicketIdentitySnapshot {
  readonly userId: string;
  readonly email: string;
  readonly username: string;
  readonly displayName: string | null;
  readonly role: RoleCode;
  readonly status: UserLifecycleChangedStatus;
}

export interface TicketIdentitySyncResult {
  readonly userId: string;
  readonly action: 'created' | 'reactivated' | 'unchanged' | 'revoked' | 'noop';
  readonly status: 'ACTIVE' | 'REVOKED' | 'NONE';
  readonly zammadUserId: number | null;
}

export interface TicketIdentityBackfillFailure {
  readonly userId: string;
  readonly code: string;
}

export interface TicketIdentityBackfillSummary {
  readonly total: number;
  readonly created: number;
  readonly reactivated: number;
  readonly unchanged: number;
  readonly failed: number;
  readonly failures: readonly TicketIdentityBackfillFailure[];
}

/**
 * Coordinates two-way Ticket identity provisioning & revocation across Zammad
 * and the Ticket identity mapping store without polluting IAM transactions.
 */
export class TicketIdentitySyncService {
  private readonly scope: MappingScope;

  constructor(
    private readonly identities: HumanDirectoryPort,
    private readonly agentProvisioning: ZammadAgentProvisioningPort,
    private readonly mappingSync: IdentityMappingSyncPort,
    private readonly uow: UnitOfWorkPort,
    private readonly outbox: OutboxWriterPort,
    scope: MappingScope,
    private readonly now: () => Date = () => new Date(),
  ) {
    validateMappingScope(scope);
    this.scope = Object.freeze({ ...scope });
  }

  async syncUser(
    snapshot: TicketIdentitySnapshot,
    options: {
      readonly actorUserId: string;
      readonly approvalReference: string;
    },
  ): Promise<TicketIdentitySyncResult> {
    validateCoreUserId(snapshot.userId);
    validateCoreUserId(options.actorUserId);

    const shouldGrant =
      isTicketEligibleRole(snapshot.role) && snapshot.status === 'ACTIVE';

    if (shouldGrant) {
      const provisioned = await this.agentProvisioning.ensureEligibleAgent({
        email: snapshot.email,
        username: snapshot.username,
        displayName: snapshot.displayName,
      });

      const timestamp = this.now();
      const result = await this.uow.run(async (context) => {
        const synced = await this.mappingSync.upsertActiveMapping(
          {
            coreUserId: snapshot.userId,
            zammadUserId: provisioned.zammadUserId,
            approvedByCoreUserId: options.actorUserId,
            approvalReference: options.approvalReference,
            now: timestamp,
          },
          context,
        );
        if (synced.outcome !== 'unchanged') {
          await this.outbox.append(
            this.buildAuditFact({
              actorUserId: options.actorUserId,
              action:
                synced.outcome === 'created'
                  ? 'ticket.identity_mapping.created'
                  : 'ticket.identity_mapping.reactivated',
              mapping: synced.mapping,
              occurredAt: timestamp,
            }),
            context,
          );
        }
        return synced;
      });

      return {
        userId: snapshot.userId,
        action: result.outcome,
        status: 'ACTIVE',
        zammadUserId: result.mapping.zammadUserId,
      };
    }

    const existing = await this.mappingSync.findAnyMapping(snapshot.userId);
    if (!existing || existing.status !== 'ACTIVE') {
      return {
        userId: snapshot.userId,
        action: 'noop',
        status: existing?.status ?? 'NONE',
        zammadUserId: existing?.zammadUserId ?? null,
      };
    }

    await this.agentProvisioning.revokeGroupAccess(existing.zammadUserId);

    const timestamp = this.now();
    const revoked = await this.uow.run(async (context) => {
      const next = await this.mappingSync.revokeMapping(
        {
          coreUserId: snapshot.userId,
          approvedByCoreUserId: options.actorUserId,
          approvalReference: options.approvalReference,
          now: timestamp,
        },
        context,
      );
      if (next) {
        await this.outbox.append(
          this.buildAuditFact({
            actorUserId: options.actorUserId,
            action: 'ticket.identity_mapping.revoked',
            mapping: next,
            occurredAt: timestamp,
          }),
          context,
        );
      }
      return next;
    });

    return {
      userId: snapshot.userId,
      action: revoked ? 'revoked' : 'noop',
      status: 'REVOKED',
      zammadUserId: existing.zammadUserId,
    };
  }

  async resyncUser(
    userId: string,
    actorUserId: string,
    approvalReference = `manual-resync:${actorUserId}`,
  ): Promise<TicketIdentitySyncResult> {
    validateCoreUserId(userId);
    validateCoreUserId(actorUserId);

    const identity = await this.identities.getIdentity(userId);
    const snapshot: TicketIdentitySnapshot = identity
      ? {
          userId: identity.userId,
          email: identity.email,
          username: identity.username,
          displayName: identity.displayName,
          role: identity.role,
          status: identity.status,
        }
      : {
          userId,
          email: '',
          username: '',
          displayName: null,
          role: 'IT_ADMIN',
          status: 'DELETED',
        };

    return this.syncUser(snapshot, {
      actorUserId,
      approvalReference,
    });
  }

  async backfillEligibleUsers(
    actorUserId = 'system:ticket-backfill',
  ): Promise<TicketIdentityBackfillSummary> {
    validateCoreUserId(actorUserId);
    const users = await this.identities.listActiveByRoles(
      TICKET_ELIGIBLE_ROLES,
    );

    let created = 0;
    let reactivated = 0;
    let unchanged = 0;
    const failures: TicketIdentityBackfillFailure[] = [];

    for (const user of users) {
      try {
        const res = await this.syncUser(
          {
            userId: user.userId,
            email: user.email,
            username: user.username,
            displayName: user.displayName,
            role: user.role,
            status: user.status,
          },
          {
            actorUserId,
            approvalReference: `backfill:${actorUserId}`,
          },
        );
        if (res.action === 'created') created += 1;
        else if (res.action === 'reactivated') reactivated += 1;
        else unchanged += 1;
      } catch (error) {
        const code =
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          typeof error.code === 'string'
            ? error.code
            : 'SYNC_FAILED';
        failures.push({ userId: user.userId, code });
      }
    }

    return {
      total: users.length,
      created,
      reactivated,
      unchanged,
      failed: failures.length,
      failures,
    };
  }

  private buildAuditFact(input: {
    readonly actorUserId: string;
    readonly action:
      | 'ticket.identity_mapping.created'
      | 'ticket.identity_mapping.reactivated'
      | 'ticket.identity_mapping.revoked';
    readonly mapping: IdentityMapping;
    readonly occurredAt: Date;
  }): AuditFact {
    return {
      event_id: randomUUID(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION,
      producer: 'ticket',
      occurred_at: input.occurredAt.toISOString(),
      resource: {
        type: 'ticket.identity_mapping',
        id: JSON.stringify([this.scope.instanceKey, input.mapping.coreUserId]),
        sequence: input.mapping.revision,
      },
      payload: {
        actor: { type: 'user', id: input.actorUserId },
        action: input.action,
        changes: [
          { field: 'zammad_user_id', after: input.mapping.zammadUserId },
          { field: 'group_id', after: input.mapping.approvedGroupId },
          { field: 'status', after: input.mapping.status },
          {
            field: 'approval_reference',
            after: input.mapping.approvalReference,
          },
        ],
      },
      context: {},
    };
  }
}

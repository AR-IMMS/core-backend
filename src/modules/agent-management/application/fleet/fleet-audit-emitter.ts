import { randomUUID } from 'node:crypto';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
  type AuditFactChangeV2,
  type AuditFactV2,
  type AuditValueV2,
  type OutboxWriterPort,
  type UnitOfWorkPort,
} from '@platform/events';
import { FLEET_AUDIT_PRODUCER } from '../../contracts';
import type { FleetActorContext } from '../ports/fleet/fleet.types';

export interface FleetAuditRecordInput {
  readonly actor: FleetActorContext;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly changes: readonly AuditFactChangeV2[];
}

const ALLOWED_FIELD_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_STRING_VALUE_LEN = 256;
const MAX_ARRAY_ITEMS = 64;

/**
 * Persists durable, secret-free AuditFactV2 records via the transactional Outbox.
 * Only explicit allowlisted identifiers, hashes, counts, and status strings are stored.
 */
export class FleetAuditEmitter {
  constructor(
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly outbox: OutboxWriterPort,
    private readonly now: () => Date = () => new Date(),
    private readonly generateId: () => string = randomUUID,
  ) {}

  async emit(input: FleetAuditRecordInput): Promise<void> {
    const sanitizedChanges = input.changes.map((c) => sanitizeChange(c));
    const fact: AuditFactV2 = {
      event_id: this.generateId(),
      event_type: AUDIT_FACT_EVENT_TYPE,
      event_version: AUDIT_FACT_EVENT_VERSION_V2,
      producer: FLEET_AUDIT_PRODUCER,
      occurred_at: this.now().toISOString(),
      resource: {
        type: input.resourceType,
        id: input.resourceId || 'unknown',
        sequence: 1,
      },
      payload: {
        actor: {
          type: 'user',
          id: input.actor.actorId || 'unknown',
        },
        action: input.action,
        changes: sanitizedChanges,
      },
      context: {
        ...(input.actor.requestId ? { request_id: input.actor.requestId } : {}),
      },
    };
    await this.unitOfWork.run(async (ctx) => {
      await this.outbox.append(fact, ctx);
    });
  }
}

function sanitizeChange(change: AuditFactChangeV2): AuditFactChangeV2 {
  if (!ALLOWED_FIELD_NAME.test(change.field)) {
    throw new Error(`Disallowed fleet audit field: ${change.field}`);
  }
  return {
    field: change.field,
    ...(change.before !== undefined
      ? { before: sanitizeValue(change.before) }
      : {}),
    ...(change.after !== undefined
      ? { after: sanitizeValue(change.after) }
      : {}),
  };
}

function sanitizeValue(value: AuditValueV2): AuditValueV2 {
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => String(item).slice(0, MAX_STRING_VALUE_LEN));
  }
  if (typeof value === 'string') {
    return value.slice(0, MAX_STRING_VALUE_LEN);
  }
  return value;
}

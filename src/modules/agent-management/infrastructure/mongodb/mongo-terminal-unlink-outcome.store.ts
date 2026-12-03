import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { z } from 'zod';
import type {
  TerminalUnlinkOutcome,
  TerminalUnlinkOutcomePort,
} from '../../application/operations/terminal-unlink-outcome.port';
import { unlinkOperationId } from '../../application/unlink/unlink-operation-id';
import { fleetMongoCollection } from './fleet-mongo.types';

const schema = z
  .object({
    operationId: z.string().regex(/^[a-f0-9]{64}$/),
    bindingId: z.string().min(1),
    nodeId: z.string().min(1),
    stage: z.enum(['COMPLETED', 'REJECTED', 'RECONCILIATION_REQUIRED']),
    startedAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    failureCode: z.string().nullable(),
    revokedAt: z.string().datetime().optional(),
  })
  .strict();

function canonical(value: unknown, operationId: string): TerminalUnlinkOutcome {
  const outcome = schema.parse(value);
  if (
    outcome.operationId !== operationId ||
    unlinkOperationId(outcome.bindingId) !== operationId
  )
    throw new Error('Terminal unlink outcome identity mismatch');
  return outcome;
}

/** The Mongo _id index fences retries even after Restate history expires. */
@Injectable()
export class MongoTerminalUnlinkOutcomeStore implements TerminalUnlinkOutcomePort {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  private collection() {
    return fleetMongoCollection(
      this.connection,
      'agent_management_unlink_outcomes',
    );
  }

  async find(operationId: string): Promise<TerminalUnlinkOutcome | null> {
    const row = await this.collection().findOne({ _id: operationId });
    return row ? canonical(row.outcome, operationId) : null;
  }

  async record(value: TerminalUnlinkOutcome): Promise<void> {
    const outcome = canonical(value, value.operationId);
    try {
      await this.collection().insertOne({ _id: outcome.operationId, outcome });
    } catch (error) {
      // An ambiguous insert or duplicate is safe only if the canonical row matches.
      const existing = await this.find(outcome.operationId);
      if (!existing || JSON.stringify(existing) !== JSON.stringify(outcome))
        throw error;
    }
  }
}

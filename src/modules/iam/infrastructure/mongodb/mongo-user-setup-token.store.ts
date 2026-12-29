import type { ClientSession } from 'mongoose';
import type { UnitOfWorkContext } from '@platform/events';
import type {
  SetupDeliveryRecord,
  UserSetupTokenStorePort,
} from '../../application/ports/user-setup-token-store.port';

interface TokenQuery {
  select(fields: string): TokenQuery;
  session(session: ClientSession): TokenQuery;
  lean(): { exec(): Promise<TokenDocument | null> };
  exec(): Promise<TokenDocument | null>;
}

interface TokenWriteQuery {
  exec(): Promise<unknown>;
}

interface TokenDocument extends Omit<SetupDeliveryRecord, 'encryptedToken'> {
  readonly tokenHash: string;
  readonly encryptedToken: SetupDeliveryRecord['encryptedToken'] | null;
}

export interface MongoUserSetupTokenModel {
  create(
    documents: readonly Record<string, unknown>[],
    options: { session: ClientSession },
  ): Promise<unknown>;
  findOne(filter: Record<string, unknown>): TokenQuery;
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: { returnDocument: 'after'; session?: ClientSession },
  ): TokenQuery;
  updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: { session: ClientSession },
  ): TokenWriteQuery;
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): TokenWriteQuery;
  deleteMany(
    filter: Record<string, unknown>,
    options: { session: ClientSession },
  ): { exec(): Promise<{ readonly deletedCount?: number }> };
}

/** Mongo persistence for one-time setup tokens and their short-lived delivery copy. */
export class MongoUserSetupTokenStore implements UserSetupTokenStorePort {
  constructor(private readonly model: MongoUserSetupTokenModel) {}

  async isPending(tokenHash: string, now: Date): Promise<boolean> {
    return (
      (await this.model
        .findOne({
          tokenHash,
          expiresAt: { $gt: now },
          consumedAt: null,
          revokedAt: null,
        })
        .lean()
        .exec()) !== null
    );
  }

  async revokePendingForUser(
    userId: string,
    revokedAt: Date,
    context: UnitOfWorkContext,
  ): Promise<void> {
    await this.model
      .updateMany(
        { userId, consumedAt: null, revokedAt: null },
        { $set: { revokedAt, encryptedToken: null } },
        { session: context as unknown as ClientSession },
      )
      .exec();
  }

  async deleteForUser(
    userId: string,
    context: UnitOfWorkContext,
  ): Promise<number> {
    const result = await this.model
      .deleteMany({ userId }, { session: context as unknown as ClientSession })
      .exec();
    return result.deletedCount ?? 0;
  }
  async create(
    input: SetupDeliveryRecord & {
      readonly tokenHash: string;
      readonly createdAt: Date;
    },
    context: UnitOfWorkContext,
  ): Promise<void> {
    await this.model.create(
      [
        {
          ...input,
          consumedAt: null,
          revokedAt: null,
          deliveredAt: null,
        },
      ],
      { session: context as unknown as ClientSession },
    );
  }

  async findPendingDelivery(
    setupRequestId: string,
    now: Date,
  ): Promise<SetupDeliveryRecord | null> {
    const token = await this.model
      .findOne({
        setupRequestId,
        expiresAt: { $gt: now },
        consumedAt: null,
        revokedAt: null,
        deliveredAt: null,
      })
      .select('+encryptedToken')
      .lean()
      .exec();
    return token?.encryptedToken
      ? { ...token, encryptedToken: token.encryptedToken }
      : null;
  }

  async markDelivered(
    setupRequestId: string,
    deliveredAt: Date,
  ): Promise<void> {
    await this.model
      .updateOne(
        { setupRequestId, deliveredAt: null },
        { $set: { deliveredAt, encryptedToken: null } },
      )
      .exec();
  }

  async consume(
    tokenHash: string,
    now: Date,
    context: UnitOfWorkContext,
  ): Promise<string | null> {
    const token = await this.model
      .findOneAndUpdate(
        {
          tokenHash,
          expiresAt: { $gt: now },
          consumedAt: null,
          revokedAt: null,
        },
        { $set: { consumedAt: now, encryptedToken: null } },
        {
          returnDocument: 'after',
          session: context as unknown as ClientSession,
        },
      )
      .lean()
      .exec();
    return token?.userId ?? null;
  }
}

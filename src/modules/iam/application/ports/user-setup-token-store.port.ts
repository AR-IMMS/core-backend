import type { UnitOfWorkContext } from '@platform/events';

export interface EncryptedSetupToken {
  readonly ciphertext: string;
  readonly iv: string;
  readonly authTag: string;
}

export interface SetupDeliveryRecord {
  readonly setupRequestId: string;
  readonly userId: string;
  readonly email: string;
  readonly username: string;
  readonly expiresAt: Date;
  readonly encryptedToken: EncryptedSetupToken;
}

export interface UserSetupTokenStorePort {
  isPending(tokenHash: string, now: Date): Promise<boolean>;
  deleteForUser(userId: string, context: UnitOfWorkContext): Promise<number>;
  revokePendingForUser(
    userId: string,
    revokedAt: Date,
    context: UnitOfWorkContext,
  ): Promise<void>;
  create(
    input: SetupDeliveryRecord & {
      readonly tokenHash: string;
      readonly createdAt: Date;
    },
    context: UnitOfWorkContext,
  ): Promise<void>;
  findPendingDelivery(
    setupRequestId: string,
    now: Date,
  ): Promise<SetupDeliveryRecord | null>;
  markDelivered(setupRequestId: string, deliveredAt: Date): Promise<void>;
  consume(
    tokenHash: string,
    now: Date,
    context: UnitOfWorkContext,
  ): Promise<string | null>;
}

export const IAM_USER_SETUP_TOKEN_STORE = Symbol('IAM_USER_SETUP_TOKEN_STORE');

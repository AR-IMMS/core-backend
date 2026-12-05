import { createHash, randomBytes, randomUUID } from 'node:crypto';

import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION,
  type AuditFact,
  type OutboxWriterPort,
  type UnitOfWorkPort,
} from '@platform/events';
import type { HumanAuthStorePort } from './ports/human-auth-store.port';
import type { PasswordHasherPort } from './ports/password-hasher.port';
import type { SetupTokenCipherPort } from './ports/setup-token-cipher.port';
import type { UserSetupTokenStorePort } from './ports/user-setup-token-store.port';
import type { AuthRateLimiterPort } from './ports/auth-rate-limiter.port';
import { AuthRateLimitExceededError } from './auth.service';
import { createUserSetupRequestedFact } from '../contracts/user-setup-requested.fact';
import { AuditSequenceConflictError } from './user-provisioning.service';

export class InvalidSetupTokenError extends Error {
  constructor() {
    super('Account setup token is invalid or expired');
    this.name = 'InvalidSetupTokenError';
  }
}

export class SetupAccountUnavailableError extends Error {
  constructor() {
    super('Account is not available for initial setup');
    this.name = 'SetupAccountUnavailableError';
  }
}

export class SetupEmailUnavailableError extends Error {
  constructor() {
    super('Account setup email delivery is not configured');
    this.name = 'SetupEmailUnavailableError';
  }
}

export class UserSetupService {
  constructor(
    private readonly users: HumanAuthStorePort,
    private readonly passwords: PasswordHasherPort,
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly outbox: OutboxWriterPort,
    private readonly tokens: UserSetupTokenStorePort,
    private readonly cipher: SetupTokenCipherPort,
    private readonly emailEnabled = true,
    private readonly ttlSeconds = 86_400,
    private readonly now: () => Date = () => new Date(),
    private readonly generateSetupRequestId: () => string = () => randomUUID(),
    private readonly generateToken: () => string = () =>
      randomBytes(32).toString('base64url'),
    private readonly rateLimiter?: AuthRateLimiterPort,
    private readonly setupLimit = 10,
  ) {}

  async checkSetupRateLimit(sourceKey: string): Promise<void> {
    if (!this.rateLimiter) return;
    const result = await this.rateLimiter.consume(
      `account-setup:${sourceKey}`,
      this.setupLimit,
      60,
    );
    if (!result.allowed) {
      throw new AuthRateLimitExceededError(result.retryAfterSeconds);
    }
  }

  async completeSetup(input: {
    readonly token: string;
    readonly newPassword: string;
  }): Promise<void> {
    const tokenHash = createHash('sha256').update(input.token).digest('hex');
    const changedAt = this.now();
    if (!(await this.tokens.isPending(tokenHash, changedAt))) {
      throw new InvalidSetupTokenError();
    }
    const passwordHash = await this.passwords.hash(input.newPassword);
    await this.unitOfWork.run(async (context) => {
      const userId = await this.tokens.consume(tokenHash, changedAt, context);
      if (!userId) throw new InvalidSetupTokenError();
      const user = await this.users.findByUserId(userId, context);
      if (!user || user.status !== 'ACTIVE' || !user.mustChangePassword) {
        throw new InvalidSetupTokenError();
      }
      const sequence = await this.users.updatePasswordWithAuditSequence(
        {
          userId,
          expectedSequence: user.auditSequence,
          passwordHash,
          changedAt,
        },
        context,
      );
      if (sequence === null) throw new AuditSequenceConflictError();
      await this.outbox.append(
        createCredentialChangedFact(userId, sequence, changedAt),
        context,
      );
    });
  }

  async resendSetupEmail(input: {
    readonly actorUserId: string;
    readonly userId: string;
  }): Promise<{ readonly expiresAt: Date }> {
    if (!this.emailEnabled) throw new SetupEmailUnavailableError();
    const occurredAt = this.now();
    const setupRequestId = this.generateSetupRequestId();
    const rawToken = this.generateToken();
    const expiresAt = new Date(occurredAt.getTime() + this.ttlSeconds * 1000);
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const encryptedToken = this.cipher.encrypt(rawToken);

    await this.unitOfWork.run(async (context) => {
      const user = await this.users.findByUserId(input.userId, context);
      if (!user || user.status !== 'ACTIVE' || !user.mustChangePassword) {
        throw new SetupAccountUnavailableError();
      }
      await this.tokens.revokePendingForUser(user.userId, occurredAt, context);
      await this.tokens.create(
        {
          setupRequestId,
          userId: user.userId,
          email: user.email,
          username: user.username,
          tokenHash,
          encryptedToken,
          expiresAt,
          createdAt: occurredAt,
        },
        context,
      );
      await this.outbox.append(
        createUserSetupRequestedFact({
          setupRequestId,
          userId: user.userId,
          email: user.email,
          username: user.username,
          expiresAt,
          occurredAt,
        }),
        context,
      );
      await this.outbox.append(
        createSetupEmailResentAuditFact({
          actorUserId: input.actorUserId,
          userId: user.userId,
          setupRequestId,
          occurredAt,
        }),
        context,
      );
    });
    return { expiresAt };
  }
}

function createCredentialChangedFact(
  userId: string,
  sequence: number,
  occurredAt: Date,
): AuditFact {
  return {
    event_id: randomUUID(),
    event_type: AUDIT_FACT_EVENT_TYPE,
    event_version: AUDIT_FACT_EVENT_VERSION,
    producer: 'iam',
    occurred_at: occurredAt.toISOString(),
    resource: { type: 'iam.user', id: userId, sequence },
    payload: {
      actor: { type: 'user', id: userId },
      action: 'iam.credential.changed',
      changes: [{ field: 'password_updated', after: true }],
    },
    context: {},
  };
}

function createSetupEmailResentAuditFact(input: {
  readonly actorUserId: string;
  readonly userId: string;
  readonly setupRequestId: string;
  readonly occurredAt: Date;
}): AuditFact {
  return {
    event_id: randomUUID(),
    event_type: AUDIT_FACT_EVENT_TYPE,
    event_version: AUDIT_FACT_EVENT_VERSION,
    producer: 'iam',
    occurred_at: input.occurredAt.toISOString(),
    resource: {
      type: 'iam.user.setup_request',
      id: input.setupRequestId,
      sequence: 2,
    },
    payload: {
      actor: { type: 'user', id: input.actorUserId },
      action: 'iam.user.setup_email.resent',
      changes: [{ field: 'setup_email_requested', after: true }],
    },
    context: {},
  };
}

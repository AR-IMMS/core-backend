import assert from 'node:assert/strict';
import { createConnection } from 'mongoose';

import { UserProvisioningService } from '@modules/iam/application/user-provisioning.service';
import { UserAdministrationService } from '@modules/iam/application/user-administration.service';
import {
  AuthService,
  hashRefreshToken,
} from '@modules/iam/application/auth.service';
import type { AccessTokenIssuerPort } from '@modules/iam/application/ports/access-token-issuer.port';
import {
  IAM_SESSION_MODEL,
  IamSessionSchema,
} from '@modules/iam/infrastructure/mongodb/iam-session.schema';
import {
  IAM_USER_MODEL,
  IamUserSchema,
} from '@modules/iam/infrastructure/mongodb/iam-user.schema';
import {
  MongoHumanAuthStore,
  type MongoHumanSessionModel,
} from '@modules/iam/infrastructure/mongodb/mongo-human-auth.store';
import {
  MongoUserAdministrationStore,
  type MongoUserAdministrationModel,
  type MongoUserAdministrationSessionModel,
} from '@modules/iam/infrastructure/mongodb/mongo-user-administration.store';
import { isIamPermissionCode } from '@modules/iam/domain/permission-catalog';
import { parseAuditFactPayloadV2 } from '@platform/events';
import type { PasswordHasherPort } from '@modules/iam/application/ports/password-hasher.port';
import { MongoOutboxStore } from '@platform/events/infrastructure/mongodb/mongo-outbox.store';
import type { MongoOutboxModel } from '@platform/events/infrastructure/mongodb/mongo-outbox.store';
import {
  OUTBOX_ENTRY_MODEL,
  OutboxEntrySchema,
} from '@platform/events/infrastructure/mongodb/outbox.schema';
import { MongoUnitOfWork } from '@platform/events/infrastructure/mongodb/mongo-unit-of-work';
import { resolveMongoTestConfig } from './mongodb-test-config';
import {
  IAM_USER_SETUP_TOKEN_MODEL,
  IamUserSetupTokenSchema,
} from '@modules/iam/infrastructure/mongodb/user-setup-token.schema';
import { MongoUserSetupTokenStore } from '@modules/iam/infrastructure/mongodb/mongo-user-setup-token.store';
import { AesGcmSetupTokenCipher } from '@modules/iam/infrastructure/crypto/aes-gcm-setup-token-cipher';

async function main(): Promise<void> {
  const { uri, dbName } = resolveMongoTestConfig();
  const connection = await createConnection(uri, {
    dbName,
    serverSelectionTimeoutMS: 5_000,
  }).asPromise();

  try {
    await connection.dropDatabase();
    const users = connection.model(IAM_USER_MODEL, IamUserSchema);
    const sessions = connection.model(IAM_SESSION_MODEL, IamSessionSchema);
    const setupTokenModel = connection.model(
      IAM_USER_SETUP_TOKEN_MODEL,
      IamUserSetupTokenSchema,
    );
    const outboxModel = connection.model(OUTBOX_ENTRY_MODEL, OutboxEntrySchema);
    await Promise.all([
      users.init(),
      sessions.init(),
      setupTokenModel.init(),
      outboxModel.init(),
    ]);

    const store = new MongoHumanAuthStore(
      users,
      sessions as unknown as MongoHumanSessionModel,
    );
    const outbox = new MongoOutboxStore(
      outboxModel as unknown as MongoOutboxModel,
    );
    const unitOfWork = new MongoUnitOfWork(connection);
    const setupTokens = new MongoUserSetupTokenStore(setupTokenModel as never);
    const setupTokenCipher = new AesGcmSetupTokenCipher('a'.repeat(64));
    const passwords: PasswordHasherPort = {
      hash: (password) => Promise.resolve(`argon2id:${password}`),
      verify: () => Promise.resolve(true),
    };
    const service = new UserProvisioningService(
      store,
      passwords,
      unitOfWork,
      outbox,
      setupTokens,
      setupTokenCipher,
      true,
      86_400,
      () => new Date('2026-10-15T12:00:00.000Z'),
      (() => {
        let nextId = 0;
        return () => `iam-provisioning-${++nextId}`;
      })(),
      (() => {
        let nextTokenId = 0;
        return () => `setup-token-for-integration-${++nextTokenId}`;
      })(),
      undefined,
      () => 'unusable-password-for-integration',
    );
    const administrationStore = new MongoUserAdministrationStore(
      users as unknown as MongoUserAdministrationModel,
      sessions as MongoUserAdministrationSessionModel,
    );
    const administration = new UserAdministrationService(
      administrationStore,
      passwords,
      unitOfWork,
      outbox,
      () => new Date('2026-10-16T12:00:00.000Z'),
      () => 'temporary-admin-reset-secret',
      setupTokens,
    );

    await runCase('provision and audit commit atomically', async () => {
      const created = await service.createUser({
        actorUserId: 'admin-1',
        username: '  Operator  ',
        email: 'OPERATOR@example.test',
        role: 'OPERATOR',
      });
      const stored = await users
        .findOne({ userId: created.userId })
        .select('+passwordHash')
        .lean();
      assert.equal(stored?.normalizedUsername, 'operator');
      assert.equal(stored?.normalizedEmail, 'operator@example.test');
      assert.equal(
        stored?.passwordHash,
        'argon2id:unusable-password-for-integration',
      );
      assert.equal(stored?.mustChangePassword, true);
      assert.equal(stored?.auditSequence, 1);
      const token = await setupTokenModel
        .findOne({ userId: created.userId })
        .select('+tokenHash +encryptedToken')
        .lean();
      assert.ok(token?.tokenHash);
      assert.ok(token?.encryptedToken?.ciphertext);
      assert.equal(
        JSON.stringify(token).includes('setup-token-for-integration'),
        false,
      );

      const fact = await outboxModel
        .findOne({
          'fact.resource.id': created.userId,
        })
        .lean();
      assert.equal(fact?.fact.event_type, 'audit.fact');
      assert.equal(fact?.fact.event_version, 1);
      assert.equal(fact?.fact.resource.sequence, 1);
      const payload = fact?.fact.payload;
      assert.equal(
        typeof payload === 'object' && payload !== null && 'action' in payload
          ? payload.action
          : undefined,
        'iam.user.created',
      );
      assert.equal(
        JSON.stringify(fact?.fact).includes('temporary-secret-for-integration'),
        false,
      );
    });

    await runCase(
      'Outbox failure rolls back the provisioned user',
      async () => {
        const failingService = new UserProvisioningService(
          store,
          passwords,
          unitOfWork,
          {
            append: () => Promise.reject(new Error('outbox unavailable')),
          },
          setupTokens,
          setupTokenCipher,
          true,
          86_400,
          () => new Date(),
          () => 'iam-provisioning-rollback',
          () => 'setup-token-for-rollback',
          undefined,
          () => 'unusable-password-for-rollback',
        );
        await assert.rejects(
          failingService.createUser({
            actorUserId: 'admin-1',
            username: 'RollbackUser',
            email: 'rollback@example.test',
            role: 'TECHNICIAN',
          }),
          /outbox unavailable/,
        );
        assert.equal(
          await users.countDocuments({ userId: 'iam-provisioning-rollback' }),
          0,
        );
        assert.equal(
          await setupTokenModel.countDocuments({
            userId: 'iam-provisioning-rollback',
          }),
          0,
        );
        assert.equal(
          await outboxModel.countDocuments({
            'fact.resource.id': 'iam-provisioning-rollback',
          }),
          0,
        );
      },
    );

    await runCase('concurrent seeds create one initial IT Admin', async () => {
      const [first, second] = await Promise.all([
        service.bootstrapInitialAdmin({
          userId: 'seed-admin-a',
          username: 'ITAdminA',
          email: 'it-admin-a@example.test',
          initialPassword: 'deployment-secret-a',
        }),
        service.bootstrapInitialAdmin({
          userId: 'seed-admin-b',
          username: 'ITAdminB',
          email: 'it-admin-b@example.test',
          initialPassword: 'deployment-secret-b',
        }),
      ]);
      assert.deepEqual([first, second].sort(), ['already-exists', 'created']);
      assert.equal(await users.countDocuments({ role: 'IT_ADMIN' }), 1);
      assert.equal(
        await outboxModel.countDocuments({
          'fact.payload.action': 'iam.user.created',
        }),
        2,
      );
    });

    await runCase(
      'concurrent refresh-token replay has one winner and revokes the session',
      async () => {
        const target = await users
          .findOne({ normalizedUsername: 'operator' })
          .lean();
        assert.ok(target);
        const refreshToken = 'R'.repeat(43);
        await store.create({
          sessionId: 'iam-auth-refresh-race',
          userId: target.userId,
          refreshTokenHash: hashRefreshToken(refreshToken),
          expiresAt: new Date('2026-10-22T12:00:00.000Z'),
        });
        const tokens: AccessTokenIssuerPort = {
          issueAccessToken: () => Promise.resolve('signed-access-token'),
        };
        const auth = new AuthService(
          store,
          store,
          passwords,
          tokens,
          900,
          604_800,
          () => new Date('2026-10-15T12:00:00.000Z'),
        );
        const results = await Promise.allSettled([
          auth.refresh(refreshToken),
          auth.refresh(refreshToken),
        ]);
        assert.equal(
          results.filter((result) => result.status === 'fulfilled').length,
          1,
        );
        assert.equal(
          results.filter((result) => result.status === 'rejected').length,
          1,
        );
        const storedSession = await sessions
          .findOne({ sessionId: 'iam-auth-refresh-race' })
          .lean();
        assert.ok(storedSession?.revokedAt);
      },
    );

    await runCase(
      'password change and Audit fact commit together without recording credentials',
      async () => {
        const target = await users
          .findOne({ normalizedUsername: 'operator' })
          .lean();
        assert.ok(target);
        await store.create({
          sessionId: 'iam-auth-password-current',
          userId: target.userId,
          refreshTokenHash: hashRefreshToken('P'.repeat(43)),
          expiresAt: new Date('2026-10-22T12:00:00.000Z'),
        });
        await store.create({
          sessionId: 'iam-auth-password-other',
          userId: target.userId,
          refreshTokenHash: hashRefreshToken('Q'.repeat(43)),
          expiresAt: new Date('2026-10-22T12:00:00.000Z'),
        });
        await service.changePassword({
          userId: target.userId,
          sessionId: 'iam-auth-password-current',
          currentPassword: 'old-password',
          newPassword: 'new-password-that-is-secret',
        });
        const changed = await users
          .findOne({ userId: target.userId })
          .select('+passwordHash')
          .lean();
        assert.equal(changed?.mustChangePassword, false);
        assert.equal(
          changed?.passwordHash,
          'argon2id:new-password-that-is-secret',
        );
        const otherSession = await sessions
          .findOne({ sessionId: 'iam-auth-password-other' })
          .lean();
        assert.ok(otherSession?.revokedAt);
        const fact = await outboxModel
          .findOne({ 'fact.payload.action': 'iam.credential.changed' })
          .lean();
        assert.equal(fact?.fact.event_type, 'audit.fact');
        assert.equal(fact?.fact.event_version, 1);
        assert.equal(
          JSON.stringify(fact?.fact).includes('new-password-that-is-secret'),
          false,
        );
        const failingPasswordChange = new UserProvisioningService(
          store,
          passwords,
          unitOfWork,
          {
            append: () => Promise.reject(new Error('outbox unavailable')),
          },
          setupTokens,
          setupTokenCipher,
          true,
          86_400,
          () => new Date('2026-10-15T12:00:00.000Z'),
        );
        await assert.rejects(
          failingPasswordChange.changePassword({
            userId: target.userId,
            sessionId: 'iam-auth-password-current',
            currentPassword: 'old-password',
            newPassword: 'rollback-password-must-not-persist',
          }),
          /outbox unavailable/,
        );
        const afterRollback = await users
          .findOne({ userId: target.userId })
          .select('+passwordHash')
          .lean();
        assert.equal(afterRollback?.passwordHash, changed?.passwordHash);
        assert.equal(afterRollback?.auditSequence, changed?.auditSequence);
        assert.equal(
          await outboxModel.countDocuments({
            'fact.resource.id': target.userId,
            'fact.payload.action': 'iam.credential.changed',
          }),
          1,
        );
      },
    );

    await runCase(
      'optimistic sequence allocation permits one concurrent winner',
      async () => {
        const target = await users
          .findOne({ normalizedUsername: 'operator' })
          .lean();
        assert.ok(target);
        const expectedSequence = target.auditSequence;
        const outcomes = await Promise.all(
          [1, 2].map(() =>
            unitOfWork.run((context) =>
              store.allocateAuditSequence(
                target.userId,
                expectedSequence,
                context,
              ),
            ),
          ),
        );
        assert.equal(
          outcomes.filter((sequence) => sequence === expectedSequence + 1)
            .length,
          1,
        );
        assert.equal(
          outcomes.filter((sequence) => sequence === null).length,
          1,
        );
        const updated = await users.findOne({ userId: target.userId }).lean();
        assert.equal(updated?.auditSequence, expectedSequence + 1);
      },
    );

    await runCase(
      'permission changes are persisted and audited as one valid v2 fact',
      async () => {
        const target = await users
          .findOne({ normalizedUsername: 'operator' })
          .lean();
        assert.ok(target);
        await administration.replaceAdditionalPermissions({
          actorUserId: 'admin-1',
          userId: target.userId,
          permissions: ['asset:manage'],
        });
        const fact = await outboxModel
          .findOne({
            'fact.resource.id': target.userId,
            'fact.payload.action': 'iam.user.permissions_changed',
          })
          .lean();
        assert.equal(fact?.fact.event_version, 2);
        assert.deepEqual(
          parseAuditFactPayloadV2(fact?.fact.payload, isIamPermissionCode)
            .changes,
          [
            {
              field: 'additional_permissions',
              before: [],
              after: ['asset:manage'],
            },
          ],
        );
        const updated = await users.findOne({ userId: target.userId }).lean();
        assert.deepEqual(updated?.additionalPermissions, ['asset:manage']);
      },
    );

    await runCase(
      'concurrent per-user changes preserve unique audit sequences',
      async () => {
        const target = await users
          .findOne({ normalizedUsername: 'operator' })
          .lean();
        assert.ok(target);
        const initialSequence = target.auditSequence;
        const beforeFactIds = new Set(
          (
            await outboxModel
              .find({
                'fact.resource.id': target.userId,
                'fact.payload.action': 'iam.user.updated',
              })
              .lean()
          ).map((entry) => entry.fact.event_id),
        );
        await Promise.all([
          administration.updateProfile({
            actorUserId: 'admin-1',
            userId: target.userId,
            username: 'Operator Updated',
          }),
          administration.updateProfile({
            actorUserId: 'admin-1',
            userId: target.userId,
            email: 'operator-updated@example.test',
          }),
        ]);
        const updated = await users.findOne({ userId: target.userId }).lean();
        assert.equal(updated?.auditSequence, initialSequence + 2);
        const newFacts = await outboxModel
          .find({
            'fact.resource.id': target.userId,
            'fact.payload.action': 'iam.user.updated',
          })
          .lean();
        const newSequences = newFacts
          .filter((entry) => !beforeFactIds.has(entry.fact.event_id))
          .map((entry) => entry.fact.resource.sequence)
          .sort((left, right) => left - right);
        assert.deepEqual(newSequences, [
          initialSequence + 1,
          initialSequence + 2,
        ]);
      },
    );

    await runCase(
      'outbox failure rolls back profile and session changes',
      async () => {
        const created = await service.createUser({
          actorUserId: 'admin-1',
          username: 'Rollback Admin Target',
          email: 'rollback-admin-target@example.test',
          role: 'OPERATOR',
        });
        await store.create({
          sessionId: 'iam-admin-rollback-session',
          userId: created.userId,
          refreshTokenHash: hashRefreshToken('S'.repeat(43)),
          expiresAt: new Date('2026-10-22T12:00:00.000Z'),
        });
        const failingAdministration = new UserAdministrationService(
          administrationStore,
          passwords,
          unitOfWork,
          { append: () => Promise.reject(new Error('outbox unavailable')) },
          () => new Date('2026-10-16T12:00:00.000Z'),
        );
        await assert.rejects(
          failingAdministration.setStatus({
            actorUserId: 'admin-1',
            userId: created.userId,
            status: 'INACTIVE',
          }),
          /outbox unavailable/,
        );
        const persisted = await users
          .findOne({ userId: created.userId })
          .lean();
        const session = await sessions
          .findOne({ sessionId: 'iam-admin-rollback-session' })
          .lean();
        assert.equal(persisted?.status, 'ACTIVE');
        assert.equal(session?.revokedAt, null);
      },
    );

    await runCase(
      'account removal atomically deletes IAM credentials and preserves history',
      async () => {
        const target = await service.createUser({
          actorUserId: 'admin-1',
          username: 'Removal Target',
          email: 'removal-target@example.test',
          role: 'OPERATOR',
        });
        await store.create({
          sessionId: 'iam-removal-target-session',
          userId: target.userId,
          refreshTokenHash: hashRefreshToken('D'.repeat(43)),
          expiresAt: new Date('2026-10-22T12:00:00.000Z'),
        });

        const failingAdministration = new UserAdministrationService(
          administrationStore,
          passwords,
          unitOfWork,
          { append: () => Promise.reject(new Error('outbox unavailable')) },
          () => new Date('2026-10-16T12:00:00.000Z'),
          () => 'temporary-admin-reset-secret',
          setupTokens,
        );
        await assert.rejects(
          failingAdministration.deleteUser({
            actorUserId: 'admin-1',
            userId: target.userId,
          }),
          /outbox unavailable/,
        );
        assert.ok(await users.findOne({ userId: target.userId }).lean());
        assert.equal(
          await sessions.countDocuments({ userId: target.userId }),
          1,
        );
        assert.equal(
          await setupTokenModel.countDocuments({ userId: target.userId }),
          1,
        );

        await administration.deleteUser({
          actorUserId: 'admin-1',
          userId: target.userId,
        });
        assert.equal(
          await users.findOne({ userId: target.userId }).lean(),
          null,
        );
        assert.equal(
          await sessions.countDocuments({ userId: target.userId }),
          0,
        );
        assert.equal(
          await setupTokenModel.countDocuments({ userId: target.userId }),
          0,
        );
        const deletionFact = await outboxModel
          .findOne({
            'fact.resource.id': target.userId,
            'fact.payload.action': 'iam.user.deleted',
          })
          .lean();
        assert.equal(deletionFact?.fact.resource.sequence, 2);
        assert.equal(
          JSON.stringify(deletionFact?.fact).includes(target.email),
          false,
        );
      },
    );
    await runCase(
      'concurrent admin demotions cannot remove the last active IT Admin',
      async () => {
        const firstAdmin = await users
          .findOne({ role: 'IT_ADMIN', status: 'ACTIVE' })
          .lean();
        assert.ok(firstAdmin);
        const actor = await users
          .findOne({ role: 'OPERATOR', status: 'ACTIVE' })
          .lean();
        assert.ok(actor);
        const secondAdmin = await service.createUser({
          actorUserId: firstAdmin.userId,
          username: 'Second IT Admin',
          email: 'second-it-admin@example.test',
          role: 'IT_ADMIN',
        });
        const outcomes = await Promise.allSettled([
          administration.setStatus({
            actorUserId: actor.userId,
            userId: firstAdmin.userId,
            status: 'INACTIVE',
          }),
          administration.setStatus({
            actorUserId: actor.userId,
            userId: secondAdmin.userId,
            status: 'INACTIVE',
          }),
        ]);
        assert.equal(
          outcomes.filter((outcome) => outcome.status === 'fulfilled').length,
          1,
        );
        assert.equal(
          outcomes.filter((outcome) => outcome.status === 'rejected').length,
          1,
        );
        assert.equal(
          await users.countDocuments({ role: 'IT_ADMIN', status: 'ACTIVE' }),
          1,
        );
      },
    );
    await runCase(
      'concurrent IT Admin deletions retain one active administrator',
      async () => {
        const firstAdmin = await users
          .findOne({ role: 'IT_ADMIN', status: 'ACTIVE' })
          .lean();
        assert.ok(firstAdmin);
        const actor = await users
          .findOne({ role: 'OPERATOR', status: 'ACTIVE' })
          .lean();
        assert.ok(actor);
        const secondAdmin = await service.createUser({
          actorUserId: actor.userId,
          username: 'Concurrent Delete Admin',
          email: 'concurrent-delete-admin@example.test',
          role: 'IT_ADMIN',
        });
        const outcomes = await Promise.allSettled([
          administration.deleteUser({
            actorUserId: actor.userId,
            userId: firstAdmin.userId,
          }),
          administration.deleteUser({
            actorUserId: actor.userId,
            userId: secondAdmin.userId,
          }),
        ]);
        assert.equal(
          outcomes.filter((outcome) => outcome.status === 'fulfilled').length,
          1,
        );
        assert.equal(
          outcomes.filter((outcome) => outcome.status === 'rejected').length,
          1,
        );
        assert.equal(
          await users.countDocuments({ role: 'IT_ADMIN', status: 'ACTIVE' }),
          1,
        );
      },
    );
  } finally {
    await connection.dropDatabase();
    await connection.close();
  }
}

async function runCase(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
    process.stdout.write(`PASS ${name}\n`);
  } catch (error) {
    process.stderr.write(`FAIL ${name}\n`);
    throw error;
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.stack : String(error)}\n`,
  );
  process.exitCode = 1;
});

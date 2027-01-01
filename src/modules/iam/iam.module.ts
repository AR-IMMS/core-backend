import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { getModelToken, MongooseModule } from '@nestjs/mongoose';

import { PlatformConfigModule } from '@platform/config';
import { EmailModule, MAIL_TRANSPORT_PORT } from '@platform/email';
import { OUTBOX_WRITER_PORT, UNIT_OF_WORK_PORT } from '@platform/events';
import { IAM_USER_PRESENCE_PORT } from './application/ports/user-presence.port.token';
import { IAM_USER_PRESENCE_STORE } from './application/ports/user-presence-store.token';
import {
  IAM_HUMAN_AUTH_STORE,
  IAM_HUMAN_SESSION_STORE,
} from './application/ports/human-auth-store.token';
import { IAM_PASSWORD_HASHER } from './application/ports/password-hasher.token';
import { IAM_ACCESS_TOKEN_ISSUER } from './application/ports/access-token-issuer.token';
import {
  IAM_ACCESS_TOKEN_VERIFIER,
  IAM_HUMAN_SESSION_ACCESS,
} from './application/ports/human-session-access.token';
import { UserPresenceService } from './application/user-presence.service';
import { UserProvisioningService } from './application/user-provisioning.service';
import { UserSetupEmailConsumer } from './application/user-setup-email.consumer';
import { UserSetupService } from './application/user-setup.service';
import { UserAdministrationService } from './application/user-administration.service';
import { AuthService } from './application/auth.service';
import {
  IAM_SESSION_MODEL,
  IamSessionSchema,
} from './infrastructure/mongodb/iam-session.schema';
import {
  IAM_USER_MODEL,
  IamUserSchema,
} from './infrastructure/mongodb/iam-user.schema';
import {
  MongoUserPresenceStore,
  type MongoUserPresenceModel,
  type MongoUserSessionModel,
} from './infrastructure/mongodb/mongo-user-presence.store';
import {
  MongoHumanSessionAccessStore,
  type MongoHumanSessionAccessModel,
  type MongoHumanSessionModel,
} from './infrastructure/mongodb/mongo-human-session-access.store';
import { JwtAccessTokenService } from './infrastructure/jwt/jwt-access-token.service';
import { Argon2PasswordHasher } from './infrastructure/crypto/argon2-password-hasher';
import {
  MongoHumanAuthStore,
  type MongoHumanAccountModel,
  type MongoHumanSessionModel as MongoHumanCredentialSessionModel,
} from './infrastructure/mongodb/mongo-human-auth.store';
import { HumanAccessGuard } from './presentation/human-access.guard';
import { HumanPermissionGuard } from './presentation/human-permission.guard';
import { CurrentUserController } from './presentation/current-user.controller';
import { AuthController } from './presentation/auth.controller';
import { OidcAuthController } from './presentation/oidc-auth.controller';
import {
  OidcAuthService,
  parseOidcProvidersConfig,
} from './application/oidc-auth.service';
import {
  IamCatalogController,
  UsersController,
} from './presentation/users.controller';
import { BrowserAuthController } from './presentation/browser-auth.controller';
import { IAM_AUTH_RATE_LIMITER } from './application/ports/auth-rate-limiter.token';
import { InMemoryAuthRateLimiter } from './infrastructure/rate-limit/in-memory-auth-rate-limiter';
import { MongoAuthRateLimiter } from './infrastructure/rate-limit/mongo-auth-rate-limiter';
import {
  IAM_AUTH_RATE_LIMIT_MODEL,
  IamAuthRateLimitSchema,
  type IamAuthRateLimitEntry,
} from './infrastructure/mongodb/auth-rate-limit.schema';
import {
  IAM_OIDC_PKCE_STATE_STORE,
  type OidcPkceStateStorePort,
} from './application/ports/oidc-pkce-state-store.port';
import {
  IAM_OIDC_PKCE_STATE_MODEL,
  IamOidcPkceStateSchema,
  type IamOidcPkceStateEntry,
} from './infrastructure/mongodb/oidc-pkce-state.schema';
import { MongoOidcPkceStateStore } from './infrastructure/mongodb/mongo-oidc-pkce-state.store';
import type { Model } from 'mongoose';
import { IAM_BROWSER_AUTH_CONFIG } from './presentation/browser-auth-config.token';
import { PermissionCatalogModule } from './permission-catalog.module';
import { IAM_HUMAN_ACCESS_PORT } from './application/ports/human-access.token';
import { IAM_HUMAN_ACCESS_STORE } from './application/ports/human-access-store.token';
import {
  IAM_HUMAN_DIRECTORY_PORT,
  type HumanDirectoryPort,
} from './application/ports/human-directory.port';
import { HumanAccessService } from './application/human-access.service';
import {
  MongoHumanAccessStore,
  type MongoHumanAccessModel,
} from './infrastructure/mongodb/mongo-human-access.store';
import { IAM_USER_ADMINISTRATION_STORE } from './application/ports/user-administration-store.port';
import {
  MongoUserAdministrationStore,
  type MongoUserAdministrationModel,
  type MongoUserAdministrationSessionModel,
} from './infrastructure/mongodb/mongo-user-administration.store';
import {
  IAM_USER_SETUP_TOKEN_MODEL,
  IamUserSetupTokenSchema,
} from './infrastructure/mongodb/user-setup-token.schema';
import {
  IAM_USER_SETUP_TOKEN_STORE,
  type UserSetupTokenStorePort,
} from './application/ports/user-setup-token-store.port';
import { IAM_SETUP_TOKEN_CIPHER } from './application/ports/setup-token-cipher.port';
import {
  MongoUserSetupTokenStore,
  type MongoUserSetupTokenModel,
} from './infrastructure/mongodb/mongo-user-setup-token.store';
import { AesGcmSetupTokenCipher } from './infrastructure/crypto/aes-gcm-setup-token-cipher';
import { AccountSetupController } from './presentation/account-setup.controller';

/** Composes IAM-owned identity/presence persistence and public contracts. */
@Module({
  imports: [
    PlatformConfigModule,
    EmailModule,
    PermissionCatalogModule,
    JwtModule.registerAsync({
      imports: [PlatformConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        privateKey: config.get<string>('IAM_JWT_PRIVATE_KEY'),
        publicKey: config.get<string>('IAM_JWT_PUBLIC_KEY'),
        signOptions: {
          algorithm: 'RS256' as const,
          issuer: config.getOrThrow<string>('IAM_JWT_ISSUER'),
          audience: config.getOrThrow<string>('IAM_JWT_AUDIENCE'),
          expiresIn: config.get<number>('IAM_ACCESS_TOKEN_TTL_SECONDS', 900),
        },
        verifyOptions: {
          algorithms: ['RS256'] as const,
          issuer: config.getOrThrow<string>('IAM_JWT_ISSUER'),
          audience: config.getOrThrow<string>('IAM_JWT_AUDIENCE'),
        },
      }),
    }),
    MongooseModule.forFeature([
      { name: IAM_USER_MODEL, schema: IamUserSchema },
      { name: IAM_SESSION_MODEL, schema: IamSessionSchema },
      { name: IAM_USER_SETUP_TOKEN_MODEL, schema: IamUserSetupTokenSchema },
      { name: IAM_OIDC_PKCE_STATE_MODEL, schema: IamOidcPkceStateSchema },
      { name: IAM_AUTH_RATE_LIMIT_MODEL, schema: IamAuthRateLimitSchema },
    ]),
  ],
  controllers: [
    AuthController,
    OidcAuthController,
    BrowserAuthController,
    CurrentUserController,
    UsersController,
    IamCatalogController,
    AccountSetupController,
  ],
  providers: [
    {
      provide: IAM_AUTH_RATE_LIMITER,
      useFactory: (
        config: ConfigService,
        rateLimitModel: Model<IamAuthRateLimitEntry>,
      ) =>
        config.get<string>('IAM_RATE_LIMITER_DRIVER', 'mongo') === 'memory'
          ? new InMemoryAuthRateLimiter()
          : new MongoAuthRateLimiter(rateLimitModel),
      inject: [ConfigService, getModelToken(IAM_AUTH_RATE_LIMIT_MODEL)],
    },
    {
      provide: IAM_OIDC_PKCE_STATE_STORE,
      useFactory: (model: Model<IamOidcPkceStateEntry>) =>
        new MongoOidcPkceStateStore(model),
      inject: [getModelToken(IAM_OIDC_PKCE_STATE_MODEL)],
    },
    {
      provide: IAM_USER_SETUP_TOKEN_STORE,
      useFactory: (model: MongoUserSetupTokenModel) =>
        new MongoUserSetupTokenStore(model),
      inject: [getModelToken(IAM_USER_SETUP_TOKEN_MODEL)],
    },
    {
      provide: IAM_SETUP_TOKEN_CIPHER,
      useFactory: (config: ConfigService) =>
        new AesGcmSetupTokenCipher(
          config.get<string>('IAM_SETUP_TOKEN_ENCRYPTION_KEY'),
        ),
      inject: [ConfigService],
    },
    {
      provide: IAM_BROWSER_AUTH_CONFIG,
      useFactory: (config: ConfigService) => ({
        allowedOrigins: (
          config.get<string>('IAM_BROWSER_ALLOWED_ORIGINS') ?? ''
        )
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
        csrfSecret: config.get<string>('IAM_BROWSER_CSRF_SECRET'),
        cookieSameSite: config.get<'lax' | 'none'>(
          'IAM_BROWSER_COOKIE_SAME_SITE',
          'lax',
        ),
      }),
      inject: [ConfigService],
    },
    {
      provide: IAM_USER_PRESENCE_STORE,
      useFactory: (
        userModel: MongoUserPresenceModel,
        sessionModel: MongoUserSessionModel,
      ) => new MongoUserPresenceStore(userModel, sessionModel),
      inject: [getModelToken(IAM_USER_MODEL), getModelToken(IAM_SESSION_MODEL)],
    },
    {
      provide: UserPresenceService,
      useFactory: (
        store: ConstructorParameters<typeof UserPresenceService>[0],
        config: ConfigService,
      ) =>
        new UserPresenceService(
          store,
          config.get<number>('IAM_PRESENCE_LEASE_TTL_SECONDS', 90) * 1000,
        ),
      inject: [IAM_USER_PRESENCE_STORE, ConfigService],
    },
    {
      provide: IAM_USER_PRESENCE_PORT,
      useExisting: UserPresenceService,
    },
    {
      provide: IAM_HUMAN_SESSION_ACCESS,
      useFactory: (
        userModel: MongoHumanSessionAccessModel,
        sessionModel: MongoHumanSessionModel,
      ) => new MongoHumanSessionAccessStore(userModel, sessionModel),
      inject: [getModelToken(IAM_USER_MODEL), getModelToken(IAM_SESSION_MODEL)],
    },
    {
      provide: IAM_HUMAN_ACCESS_STORE,
      useFactory: (userModel: MongoHumanAccessModel) =>
        new MongoHumanAccessStore(userModel),
      inject: [getModelToken(IAM_USER_MODEL)],
    },
    {
      provide: HumanAccessService,
      useFactory: (
        store: ConstructorParameters<typeof HumanAccessService>[0],
      ) => new HumanAccessService(store),
      inject: [IAM_HUMAN_ACCESS_STORE],
    },
    { provide: IAM_HUMAN_ACCESS_PORT, useExisting: HumanAccessService },
    {
      provide: IAM_HUMAN_DIRECTORY_PORT,
      inject: [IAM_USER_ADMINISTRATION_STORE, getModelToken(IAM_USER_MODEL)],
      useFactory: (
        store: ConstructorParameters<typeof UserAdministrationService>[0],
        userModel: ConstructorParameters<
          typeof MongoUserAdministrationStore
        >[0],
      ): HumanDirectoryPort => ({
        async getIdentity(userId) {
          const user = await store.findUser(userId);
          if (!user) return null;
          const { username, email, displayName, role, status } = user;
          return {
            userId: user.userId,
            username,
            email,
            displayName,
            role,
            status,
          };
        },
        async getIdentities(userIds) {
          if (!userIds.length) return [];
          const rows = await userModel
            .find({ userId: { $in: [...userIds] } })
            .select('userId username email displayName role status')
            .lean()
            .exec();
          return rows.map(
            ({ userId, username, email, displayName, role, status }) => ({
              userId,
              username,
              email,
              displayName,
              role,
              status,
            }),
          );
        },
        async listActiveByRoles(roles) {
          if (roles.length === 0) return [];
          const rows = await userModel
            .find({ status: 'ACTIVE', role: { $in: [...roles] } })
            .lean()
            .exec();
          return rows.map((user) => ({
            userId: user.userId,
            username: user.username,
            email: user.email,
            displayName: user.displayName,
            role: user.role,
            status: user.status,
          }));
        },
      }),
    },
    {
      provide: IAM_HUMAN_AUTH_STORE,
      useFactory: (
        userModel: MongoHumanAccountModel,
        sessionModel: MongoHumanCredentialSessionModel,
      ) => new MongoHumanAuthStore(userModel, sessionModel),
      inject: [getModelToken(IAM_USER_MODEL), getModelToken(IAM_SESSION_MODEL)],
    },
    {
      provide: IAM_HUMAN_SESSION_STORE,
      useExisting: IAM_HUMAN_AUTH_STORE,
    },
    {
      provide: IAM_ACCESS_TOKEN_VERIFIER,
      useFactory: (jwt: JwtService, config: ConfigService) =>
        new JwtAccessTokenService(
          jwt,
          config.getOrThrow<string>('IAM_JWT_ISSUER'),
          config.getOrThrow<string>('IAM_JWT_AUDIENCE'),
        ),
      inject: [JwtService, ConfigService],
    },
    {
      provide: IAM_ACCESS_TOKEN_ISSUER,
      useExisting: IAM_ACCESS_TOKEN_VERIFIER,
    },
    {
      provide: IAM_PASSWORD_HASHER,
      useClass: Argon2PasswordHasher,
    },
    {
      provide: UserProvisioningService,
      useFactory: (
        users: ConstructorParameters<typeof UserProvisioningService>[0],
        passwords: ConstructorParameters<typeof UserProvisioningService>[1],
        unitOfWork: ConstructorParameters<typeof UserProvisioningService>[2],
        outbox: ConstructorParameters<typeof UserProvisioningService>[3],
        setupTokens: ConstructorParameters<typeof UserProvisioningService>[4],
        cipher: ConstructorParameters<typeof UserProvisioningService>[5],
        config: ConfigService,
      ) =>
        new UserProvisioningService(
          users,
          passwords,
          unitOfWork,
          outbox,
          setupTokens,
          cipher,
          config.get<string>('MAIL_DRIVER', 'disabled') !== 'disabled',
          config.get<number>('IAM_SETUP_TOKEN_TTL_SECONDS', 86_400),
        ),
      inject: [
        IAM_HUMAN_AUTH_STORE,
        IAM_PASSWORD_HASHER,
        UNIT_OF_WORK_PORT,
        OUTBOX_WRITER_PORT,
        IAM_USER_SETUP_TOKEN_STORE,
        IAM_SETUP_TOKEN_CIPHER,
        ConfigService,
      ],
    },
    {
      provide: UserSetupService,
      useFactory: (
        users: ConstructorParameters<typeof UserSetupService>[0],
        passwords: ConstructorParameters<typeof UserSetupService>[1],
        unitOfWork: ConstructorParameters<typeof UserSetupService>[2],
        outbox: ConstructorParameters<typeof UserSetupService>[3],
        tokens: ConstructorParameters<typeof UserSetupService>[4],
        cipher: ConstructorParameters<typeof UserSetupService>[5],
        config: ConfigService,
        rateLimiter: ConstructorParameters<typeof UserSetupService>[11],
      ) =>
        new UserSetupService(
          users,
          passwords,
          unitOfWork,
          outbox,
          tokens,
          cipher,
          config.get<string>('MAIL_DRIVER', 'disabled') !== 'disabled',
          config.get<number>('IAM_SETUP_TOKEN_TTL_SECONDS', 86_400),
          undefined,
          undefined,
          undefined,
          rateLimiter,
          config.get<number>('IAM_ACCOUNT_SETUP_RATE_LIMIT_PER_MINUTE', 10),
        ),
      inject: [
        IAM_HUMAN_AUTH_STORE,
        IAM_PASSWORD_HASHER,
        UNIT_OF_WORK_PORT,
        OUTBOX_WRITER_PORT,
        IAM_USER_SETUP_TOKEN_STORE,
        IAM_SETUP_TOKEN_CIPHER,
        ConfigService,
        IAM_AUTH_RATE_LIMITER,
      ],
    },
    {
      provide: UserSetupEmailConsumer,
      useFactory: (
        tokens: UserSetupTokenStorePort,
        cipher: ConstructorParameters<typeof UserSetupEmailConsumer>[1],
        mail: ConstructorParameters<typeof UserSetupEmailConsumer>[2],
        config: ConfigService,
      ) =>
        new UserSetupEmailConsumer(
          tokens,
          cipher,
          mail,
          config.get<string>(
            'IAM_ACCOUNT_SETUP_URL',
            'http://localhost/account/setup',
          ),
        ),
      inject: [
        IAM_USER_SETUP_TOKEN_STORE,
        IAM_SETUP_TOKEN_CIPHER,
        MAIL_TRANSPORT_PORT,
        ConfigService,
      ],
    },
    {
      provide: IAM_USER_ADMINISTRATION_STORE,
      useFactory: (
        userModel: MongoUserAdministrationModel,
        sessionModel: MongoUserAdministrationSessionModel,
      ) => new MongoUserAdministrationStore(userModel, sessionModel),
      inject: [getModelToken(IAM_USER_MODEL), getModelToken(IAM_SESSION_MODEL)],
    },
    {
      provide: UserAdministrationService,
      useFactory: (
        users: ConstructorParameters<typeof UserAdministrationService>[0],
        passwords: ConstructorParameters<typeof UserAdministrationService>[1],
        unitOfWork: ConstructorParameters<typeof UserAdministrationService>[2],
        outbox: ConstructorParameters<typeof UserAdministrationService>[3],
        setupTokens: ConstructorParameters<typeof UserAdministrationService>[6],
      ) =>
        new UserAdministrationService(
          users,
          passwords,
          unitOfWork,
          outbox,
          undefined,
          undefined,
          setupTokens,
        ),
      inject: [
        IAM_USER_ADMINISTRATION_STORE,
        IAM_PASSWORD_HASHER,
        UNIT_OF_WORK_PORT,
        OUTBOX_WRITER_PORT,
        IAM_USER_SETUP_TOKEN_STORE,
      ],
    },
    {
      provide: AuthService,
      useFactory: (
        users: ConstructorParameters<typeof AuthService>[0],
        sessions: ConstructorParameters<typeof AuthService>[1],
        passwords: ConstructorParameters<typeof AuthService>[2],
        tokens: ConstructorParameters<typeof AuthService>[3],
        config: ConfigService,
        rateLimiter: ConstructorParameters<typeof AuthService>[9],
      ) =>
        new AuthService(
          users,
          sessions,
          passwords,
          tokens,
          config.get<number>('IAM_ACCESS_TOKEN_TTL_SECONDS', 900),
          config.get<number>('IAM_REFRESH_SESSION_TTL_SECONDS', 604_800),
          undefined,
          undefined,
          undefined,
          rateLimiter,
          config.get<number>('IAM_LOGIN_RATE_LIMIT_PER_MINUTE', 5),
          config.get<number>('IAM_REFRESH_RATE_LIMIT_PER_MINUTE', 30),
        ),
      inject: [
        IAM_HUMAN_AUTH_STORE,
        IAM_HUMAN_SESSION_STORE,
        IAM_PASSWORD_HASHER,
        IAM_ACCESS_TOKEN_ISSUER,
        ConfigService,
        IAM_AUTH_RATE_LIMITER,
      ],
    },
    {
      provide: OidcAuthService,
      useFactory: (
        config: ConfigService,
        users: ConstructorParameters<typeof OidcAuthService>[1],
        auth: AuthService,
        stateStore: OidcPkceStateStorePort,
      ) =>
        new OidcAuthService(
          parseOidcProvidersConfig(
            config.get<string>('IAM_OIDC_PROVIDERS_JSON'),
          ),
          users,
          auth,
          undefined,
          undefined,
          stateStore,
        ),
      inject: [
        ConfigService,
        IAM_HUMAN_AUTH_STORE,
        AuthService,
        IAM_OIDC_PKCE_STATE_STORE,
      ],
    },
    { provide: APP_GUARD, useClass: HumanAccessGuard },
    { provide: APP_GUARD, useClass: HumanPermissionGuard },
  ],
  exports: [
    IAM_USER_PRESENCE_PORT,
    IAM_HUMAN_ACCESS_PORT,
    IAM_HUMAN_DIRECTORY_PORT,
    PermissionCatalogModule,
    UserSetupEmailConsumer,
  ],
})
export class IamModule {}

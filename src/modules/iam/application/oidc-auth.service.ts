import {
  createHash,
  createPublicKey,
  randomBytes,
  verify,
  type JsonWebKey,
} from 'node:crypto';
import type { RoleCode } from '../domain/role-permissions';
import type { AuthService, AuthTokenSet } from './auth.service';
import type { HumanAuthStorePort } from './ports/human-auth-store.port';

export interface OidcProviderConfig {
  readonly id: string;
  readonly displayName: string;
  readonly issuerUrl: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly redirectUri: string;
  readonly scopes?: readonly string[];
  readonly allowJitProvisioning?: boolean;
  readonly defaultRole?: RoleCode;
}

export interface PublicOidcProviderInfo {
  readonly id: string;
  readonly display_name: string;
}

interface DiscoveryDoc {
  readonly issuer: string;
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
  readonly jwks_uri: string;
}

interface PendingPkceState {
  readonly providerId: string;
  readonly codeVerifier: string;
  readonly nonce: string;
  readonly expiresAt: number;
}

interface JwksResponse {
  readonly keys: ReadonlyArray<
    JsonWebKey & { readonly kid?: string; readonly alg?: string }
  >;
}

export class OidcConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OidcConfigurationError';
  }
}

export class OidcAuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OidcAuthenticationError';
  }
}

export type FetchLike = typeof fetch;

const STATE_TTL_MS = 10 * 60 * 1000;

/** Parses JSON provider array from IAM_OIDC_PROVIDERS_JSON safely. */
export function parseOidcProvidersConfig(
  rawJson: string | undefined,
): readonly OidcProviderConfig[] {
  const trimmed = rawJson?.trim() ?? '';
  if (!trimmed) {
    return [];
  }
  const parsed: unknown = JSON.parse(trimmed);
  if (!Array.isArray(parsed)) {
    throw new OidcConfigurationError(
      'IAM_OIDC_PROVIDERS_JSON must be a JSON array',
    );
  }
  return parsed.map((item) => {
    const p = item as Partial<OidcProviderConfig>;
    if (
      !p.id ||
      !p.displayName ||
      !p.issuerUrl ||
      !p.clientId ||
      !p.redirectUri
    ) {
      throw new OidcConfigurationError(
        'Each OIDC provider requires id, displayName, issuerUrl, clientId, redirectUri',
      );
    }
    return {
      id: p.id.trim(),
      displayName: p.displayName.trim(),
      issuerUrl: p.issuerUrl.trim().replace(/\/+$/, ''),
      clientId: p.clientId.trim(),
      clientSecret: p.clientSecret?.trim() || undefined,
      redirectUri: p.redirectUri.trim(),
      scopes: p.scopes?.length ? p.scopes : ['openid', 'profile', 'email'],
      allowJitProvisioning: p.allowJitProvisioning ?? true,
      defaultRole: p.defaultRole ?? 'OPERATOR',
    };
  });
}

/** Handles OIDC Discovery, PKCE S256 login start, token exchange, and JWKS ID token verification. */
export class OidcAuthService {
  private readonly providersById: ReadonlyMap<string, OidcProviderConfig>;
  private readonly discoveryCache = new Map<string, DiscoveryDoc>();
  private readonly pendingStates = new Map<string, PendingPkceState>();

  constructor(
    providers: readonly OidcProviderConfig[],
    private readonly users: HumanAuthStorePort,
    private readonly auth: AuthService,
    private readonly fetchFn: FetchLike = fetch,
    private readonly nowMs: () => number = () => Date.now(),
  ) {
    this.providersById = new Map(providers.map((p) => [p.id, p]));
  }

  listProviders(): readonly PublicOidcProviderInfo[] {
    return [...this.providersById.values()].map((p) => ({
      id: p.id,
      display_name: p.displayName,
    }));
  }

  async startLogin(
    providerId: string,
  ): Promise<{ readonly authorization_url: string; readonly state: string }> {
    const provider = this.providersById.get(providerId);
    if (!provider) {
      throw new OidcConfigurationError(`Unknown OIDC provider "${providerId}"`);
    }
    const discovery = await this.getDiscovery(provider);
    this.pruneExpiredStates();

    const state = randomBytes(24).toString('base64url');
    const nonce = randomBytes(24).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');

    this.pendingStates.set(state, {
      providerId: provider.id,
      codeVerifier,
      nonce,
      expiresAt: this.nowMs() + STATE_TTL_MS,
    });

    const url = new URL(discovery.authorization_endpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', provider.clientId);
    url.searchParams.set('redirect_uri', provider.redirectUri);
    url.searchParams.set(
      'scope',
      (provider.scopes ?? ['openid', 'profile', 'email']).join(' '),
    );
    url.searchParams.set('state', state);
    url.searchParams.set('nonce', nonce);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');

    return { authorization_url: url.toString(), state };
  }

  async completeCallback(input: {
    readonly providerId: string;
    readonly code: string;
    readonly state: string;
  }): Promise<AuthTokenSet> {
    const provider = this.providersById.get(input.providerId);
    if (!provider) {
      throw new OidcConfigurationError(
        `Unknown OIDC provider "${input.providerId}"`,
      );
    }
    const pending = this.pendingStates.get(input.state);
    this.pendingStates.delete(input.state);
    if (
      !pending ||
      pending.providerId !== provider.id ||
      pending.expiresAt <= this.nowMs()
    ) {
      throw new OidcAuthenticationError('OIDC state is invalid or expired');
    }

    const discovery = await this.getDiscovery(provider);
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code: input.code,
      redirect_uri: provider.redirectUri,
      client_id: provider.clientId,
      code_verifier: pending.codeVerifier,
    });
    if (provider.clientSecret) {
      form.set('client_secret', provider.clientSecret);
    }

    const tokenRes = await this.fetchFn(discovery.token_endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    });
    if (!tokenRes.ok) {
      throw new OidcAuthenticationError(
        `OIDC token exchange failed with status ${tokenRes.status}`,
      );
    }
    const tokenPayload = (await tokenRes.json()) as {
      readonly id_token?: string;
    };
    if (!tokenPayload.id_token) {
      throw new OidcAuthenticationError('OIDC token response missing id_token');
    }

    const claims = await this.verifyIdToken(
      tokenPayload.id_token,
      discovery,
      provider.clientId,
      pending.nonce,
    );
    if (!claims.sub || !claims.email) {
      throw new OidcAuthenticationError(
        'OIDC id_token missing required sub or email claims',
      );
    }

    if (!this.users.upsertOidcUser) {
      throw new OidcAuthenticationError('OIDC user provisioning unavailable');
    }
    const user = await this.users.upsertOidcUser({
      providerId: provider.id,
      subject: claims.sub,
      email: claims.email,
      displayName: claims.name ?? null,
      role: provider.defaultRole ?? 'OPERATOR',
      allowJitProvisioning: provider.allowJitProvisioning ?? true,
    });
    if (!user) {
      throw new OidcAuthenticationError(
        'User is inactive or not provisioned for SSO',
      );
    }

    return this.auth.issueSessionForUser(user);
  }

  private async getDiscovery(
    provider: OidcProviderConfig,
  ): Promise<DiscoveryDoc> {
    const cached = this.discoveryCache.get(provider.id);
    if (cached) {
      return cached;
    }
    const res = await this.fetchFn(
      `${provider.issuerUrl}/.well-known/openid-configuration`,
      { headers: { Accept: 'application/json' } },
    );
    if (!res.ok) {
      throw new OidcAuthenticationError(
        `Failed OIDC discovery for ${provider.id} (${res.status})`,
      );
    }
    const doc = (await res.json()) as Partial<DiscoveryDoc>;
    if (
      !doc.issuer ||
      !doc.authorization_endpoint ||
      !doc.token_endpoint ||
      !doc.jwks_uri
    ) {
      throw new OidcAuthenticationError('Incomplete OIDC discovery document');
    }
    const resolved: DiscoveryDoc = {
      issuer: doc.issuer,
      authorization_endpoint: doc.authorization_endpoint,
      token_endpoint: doc.token_endpoint,
      jwks_uri: doc.jwks_uri,
    };
    this.discoveryCache.set(provider.id, resolved);
    return resolved;
  }

  private async verifyIdToken(
    idToken: string,
    discovery: DiscoveryDoc,
    clientId: string,
    expectedNonce: string,
  ): Promise<{
    readonly sub: string;
    readonly email: string;
    readonly name?: string;
  }> {
    const parts = idToken.split('.');
    if (parts.length !== 3) {
      throw new OidcAuthenticationError('Malformed OIDC id_token');
    }
    const [rawHeader, rawPayload, rawSig] = parts;
    const header = JSON.parse(
      Buffer.from(rawHeader, 'base64url').toString('utf8'),
    ) as { readonly alg?: string; readonly kid?: string };
    const claims = JSON.parse(
      Buffer.from(rawPayload, 'base64url').toString('utf8'),
    ) as {
      readonly iss?: string;
      readonly aud?: string | readonly string[];
      readonly exp?: number;
      readonly nonce?: string;
      readonly sub?: string;
      readonly email?: string;
      readonly name?: string;
    };

    const alg = header.alg ?? '';
    const digestAlg =
      alg === 'RS256' || alg === 'ES256'
        ? 'sha256'
        : alg === 'RS384' || alg === 'ES384'
          ? 'sha384'
          : null;
    if (!digestAlg) {
      throw new OidcAuthenticationError(`Unsupported id_token alg "${alg}"`);
    }

    const jwksRes = await this.fetchFn(discovery.jwks_uri, {
      headers: { Accept: 'application/json' },
    });
    if (!jwksRes.ok) {
      throw new OidcAuthenticationError('Failed to fetch OIDC JWKS');
    }
    const jwks = (await jwksRes.json()) as JwksResponse;
    const matchingKey =
      jwks.keys?.find((k) => !header.kid || k.kid === header.kid) ??
      jwks.keys?.[0];
    if (!matchingKey) {
      throw new OidcAuthenticationError('No matching JWK found for id_token');
    }

    const publicKey = createPublicKey({ key: matchingKey, format: 'jwk' });
    const signedData = Buffer.from(`${rawHeader}.${rawPayload}`);
    const sigBuf = Buffer.from(rawSig, 'base64url');
    const verified = verify(
      digestAlg,
      signedData,
      alg.startsWith('ES')
        ? { key: publicKey, dsaEncoding: 'ieee-p1363' }
        : publicKey,
      sigBuf,
    );
    if (!verified) {
      throw new OidcAuthenticationError('Invalid id_token signature');
    }

    if (claims.iss !== discovery.issuer) {
      throw new OidcAuthenticationError('id_token issuer mismatch');
    }
    const audOk = Array.isArray(claims.aud)
      ? claims.aud.includes(clientId)
      : claims.aud === clientId;
    if (!audOk) {
      throw new OidcAuthenticationError('id_token audience mismatch');
    }
    const nowSec = Math.floor(this.nowMs() / 1000);
    if (typeof claims.exp !== 'number' || claims.exp <= nowSec) {
      throw new OidcAuthenticationError('id_token has expired');
    }
    if (claims.nonce !== expectedNonce) {
      throw new OidcAuthenticationError('id_token nonce mismatch');
    }

    return {
      sub: claims.sub ?? '',
      email: claims.email ?? '',
      name: claims.name,
    };
  }

  private pruneExpiredStates(): void {
    const now = this.nowMs();
    for (const [k, v] of this.pendingStates.entries()) {
      if (v.expiresAt <= now) {
        this.pendingStates.delete(k);
      }
    }
  }
}

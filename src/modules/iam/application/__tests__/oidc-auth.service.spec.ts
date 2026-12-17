import { createHash, createSign, generateKeyPairSync } from 'node:crypto';
import {
  OidcAuthenticationError,
  OidcAuthService,
  parseOidcProvidersConfig,
  type FetchLike,
} from '../oidc-auth.service';
import type { AuthService } from '../auth.service';
import type {
  HumanAuthStorePort,
  HumanCredentialRecord,
} from '../ports/human-auth-store.port';

function signRs256Jwt(
  payload: Record<string, unknown>,
  privateKeyPem: string,
  kid = 'k1',
): string {
  const header = Buffer.from(
    JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }),
  ).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  const sig = signer.sign(privateKeyPem).toString('base64url');
  return `${header}.${body}.${sig}`;
}

function resolveRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe('OidcAuthService', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const jwk = publicKey.export({ format: 'jwk' });
  const privatePem = privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  }) as string;

  const issuer = 'https://sso.corp.example';
  const clientId = 'ar-imms-web';
  const redirectUri = 'https://ar-imms.example/auth/callback';

  it('parses provider JSON cleanly and executes PKCE S256 + RS256 JWKS callback', async () => {
    const providers = parseOidcProvidersConfig(
      JSON.stringify([
        {
          id: 'okta',
          displayName: 'Corporate Okta',
          issuerUrl: issuer,
          clientId,
          redirectUri,
        },
      ]),
    );

    const ssoUser: HumanCredentialRecord = {
      userId: '11111111-1111-4111-8111-111111111111',
      username: 'alice-11111111',
      email: 'alice@corp.example',
      normalizedUsername: 'alice-11111111',
      normalizedEmail: 'alice@corp.example',
      displayName: 'Alice',
      role: 'OPERATOR',
      status: 'ACTIVE',
      additionalPermissions: [],
      authProvider: 'OIDC',
      mustChangePassword: false,
      auditSequence: 0,
    };

    const upsertOidcUser = jest.fn().mockResolvedValue(ssoUser);
    const issueSessionForUser = jest.fn().mockResolvedValue({
      accessToken: 'jwt-access',
      refreshToken: 'refresh-secret',
      tokenType: 'Bearer',
      expiresIn: 900,
      refreshExpiresAt: new Date('2026-12-24T00:00:00.000Z'),
      mustChangePassword: false,
    });

    let capturedNonce = '';
    let capturedChallenge = '';
    let exchangedVerifier = '';

    const mockFetch: FetchLike = (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url = resolveRequestUrl(input);
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              issuer,
              authorization_endpoint: `${issuer}/authorize`,
              token_endpoint: `${issuer}/token`,
              jwks_uri: `${issuer}/keys`,
            }),
            { status: 200 },
          ),
        );
      }
      if (url === `${issuer}/token`) {
        const rawBody = typeof init?.body === 'string' ? init.body : '';
        const bodyParams = new URLSearchParams(rawBody);
        exchangedVerifier = bodyParams.get('code_verifier') ?? '';
        const idToken = signRs256Jwt(
          {
            iss: issuer,
            aud: clientId,
            sub: 'oidc-sub-42',
            email: 'alice@corp.example',
            name: 'Alice',
            nonce: capturedNonce,
            exp: Math.floor(Date.now() / 1000) + 300,
          },
          privatePem,
        );
        return Promise.resolve(
          new Response(JSON.stringify({ id_token: idToken }), {
            status: 200,
          }),
        );
      }
      if (url === `${issuer}/keys`) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ keys: [{ ...jwk, kid: 'k1', alg: 'RS256' }] }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    };

    const service = new OidcAuthService(
      providers,
      { upsertOidcUser } as unknown as HumanAuthStorePort,
      { issueSessionForUser } as unknown as AuthService,
      mockFetch,
    );

    expect(service.listProviders()).toEqual([
      { id: 'okta', display_name: 'Corporate Okta' },
    ]);

    const started = await service.startLogin('okta');
    const authUrl = new URL(started.authorization_url);
    capturedNonce = authUrl.searchParams.get('nonce') ?? '';
    capturedChallenge = authUrl.searchParams.get('code_challenge') ?? '';
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');

    const tokens = await service.completeCallback({
      providerId: 'okta',
      code: 'auth-code-123',
      state: started.state,
    });

    expect(
      createHash('sha256').update(exchangedVerifier).digest('base64url'),
    ).toBe(capturedChallenge);
    expect(upsertOidcUser).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'okta',
        subject: 'oidc-sub-42',
        email: 'alice@corp.example',
      }),
    );
    expect(tokens.accessToken).toBe('jwt-access');

    // State replay must be rejected.
    await expect(
      service.completeCallback({
        providerId: 'okta',
        code: 'auth-code-123',
        state: started.state,
      }),
    ).rejects.toBeInstanceOf(OidcAuthenticationError);
  });

  it('rejects tampered or invalid id_token signatures', async () => {
    const providers = parseOidcProvidersConfig(
      JSON.stringify([
        {
          id: 'okta',
          displayName: 'Corporate Okta',
          issuerUrl: issuer,
          clientId,
          redirectUri,
        },
      ]),
    );
    const { privateKey: wrongPrivateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    const wrongPem = wrongPrivateKey.export({
      type: 'pkcs8',
      format: 'pem',
    }) as string;

    let capturedNonce = '';
    const mockFetch: FetchLike = (input: RequestInfo | URL) => {
      const url = resolveRequestUrl(input);
      if (url.endsWith('openid-configuration')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              issuer,
              authorization_endpoint: `${issuer}/authorize`,
              token_endpoint: `${issuer}/token`,
              jwks_uri: `${issuer}/keys`,
            }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith('/token')) {
        const idToken = signRs256Jwt(
          {
            iss: issuer,
            aud: clientId,
            sub: 'oidc-sub-42',
            email: 'alice@corp.example',
            nonce: capturedNonce,
            exp: Math.floor(Date.now() / 1000) + 300,
          },
          wrongPem,
        );
        return Promise.resolve(
          new Response(JSON.stringify({ id_token: idToken }), {
            status: 200,
          }),
        );
      }
      return Promise.resolve(
        JSON.stringify({ keys: [{ ...jwk, kid: 'k1', alg: 'RS256' }] }),
      ).then((body) => new Response(body, { status: 200 }));
    };

    const service = new OidcAuthService(
      providers,
      {} as HumanAuthStorePort,
      {} as AuthService,
      mockFetch,
    );
    const started = await service.startLogin('okta');
    capturedNonce =
      new URL(started.authorization_url).searchParams.get('nonce') ?? '';

    await expect(
      service.completeCallback({
        providerId: 'okta',
        code: 'code',
        state: started.state,
      }),
    ).rejects.toThrow('Invalid id_token signature');
  });
});

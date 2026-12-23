import { envSchema } from '../env.schema';

describe('validated runtime configuration', () => {
  /** It supplies the agreed presence lease defaults without requiring IAM activation. */
  test('defaults presence lease and IAM token settings', () => {
    const config = envSchema.parse({});

    expect(config.IAM_PRESENCE_LEASE_TTL_SECONDS).toBe(90);
    expect(config.IAM_ACCESS_TOKEN_TTL_SECONDS).toBe(900);
    expect(config.IAM_REFRESH_SESSION_TTL_SECONDS).toBe(604_800);
    expect(config.IAM_LOGIN_RATE_LIMIT_PER_MINUTE).toBe(5);
    expect(config.IAM_REFRESH_RATE_LIMIT_PER_MINUTE).toBe(30);
  });

  test('accepts mounted Fleet client credentials and a mounted server CA', () => {
    expect(
      envSchema.safeParse({
        FLEET_MANAGER_GRPC_TARGET: 'fleet-manager:18083',
        FLEET_CLIENT_CERTIFICATE_FILE: '/run/fleet/tls/core-client.crt',
        FLEET_CLIENT_KEY_FILE: '/run/fleet/tls/core-client.key',
        FLEET_CA_CERTIFICATE_FILE: '/run/fleet/tls/fleet-server.crt',
      }).success,
    ).toBe(true);
  });

  test('rejects incomplete or mixed Fleet file credential configuration', () => {
    expect(
      envSchema.safeParse({
        FLEET_MANAGER_GRPC_TARGET: 'fleet-manager:18083',
        FLEET_CLIENT_CERTIFICATE_FILE: '/run/fleet/tls/core-client.crt',
      }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({
        FLEET_MANAGER_GRPC_TARGET: 'fleet-manager:18083',
        FLEET_CLIENT_CERTIFICATE: 'cert',
        FLEET_CLIENT_KEY_FILE: '/run/fleet/tls/core-client.key',
      }).success,
    ).toBe(false);
  });

  test('leaves the optional Fleet integration disabled without Fleet settings', () => {
    const config = envSchema.parse({});
    expect(config.FLEET_REQUEST_TIMEOUT_MS).toBe(5_000);
  });

  test('validates FLEET_MANAGER_GRPC_TARGET host:port format and mTLS cert requirements', () => {
    expect(
      envSchema.safeParse({
        FLEET_MANAGER_GRPC_TARGET: 'fleet-manager:18083',
      }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({
        FLEET_MANAGER_GRPC_TARGET: 'https://fleet-manager:18083',
        FLEET_CLIENT_CERTIFICATE: 'cert',
        FLEET_CLIENT_KEY: 'key',
      }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({
        FLEET_MANAGER_GRPC_TARGET: 'fleet-manager:18083',
        FLEET_CLIENT_CERTIFICATE_FILE: '/run/fleet/tls/core-client.crt',
        FLEET_CLIENT_KEY_FILE: '/run/fleet/tls/core-client.key',
        FLEET_CA_CERTIFICATE_FILE: '/run/fleet/tls/fleet-ca.crt',
      }).success,
    ).toBe(true);
  });

  test('defaults outbound email to disabled and validates SMTP setup settings', () => {
    expect(envSchema.parse({}).MAIL_DRIVER).toBe('disabled');
    expect(
      envSchema.safeParse({
        MAIL_DRIVER: 'smtp',
      }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({
        MAIL_DRIVER: 'smtp',
        MAIL_SMTP_HOST: 'smtp.ethereal.email',
        MAIL_SMTP_PORT: 587,
        MAIL_FROM: 'Internal <no-reply@system.local>',
        IAM_ACCOUNT_SETUP_URL: 'http://localhost:3000/account/setup',
        IAM_SETUP_TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
      }).success,
    ).toBe(true);
  });

  test('requires a Resend API key and sender when the Resend driver is enabled', () => {
    expect(
      envSchema.safeParse({
        MAIL_DRIVER: 'resend',
        MAIL_FROM: 'no-reply@example.com',
        IAM_ACCOUNT_SETUP_URL: 'https://app.example.com/account/setup',
        IAM_SETUP_TOKEN_ENCRYPTION_KEY: 'b'.repeat(64),
      }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({
        MAIL_DRIVER: 'resend',
        MAIL_API_KEY: 're_test_key',
        MAIL_FROM: 'no-reply@example.com',
        IAM_ACCOUNT_SETUP_URL: 'https://app.example.com/account/setup',
        IAM_SETUP_TOKEN_ENCRYPTION_KEY: 'b'.repeat(64),
      }).success,
    ).toBe(true);
  });

  test('rejects insecure or credential-bearing account setup URLs', () => {
    for (const url of [
      'http://app.example.com/account/setup',
      'https://user:password@app.example.com/account/setup',
      'https://app.example.com/account/setup#token',
    ]) {
      expect(
        envSchema.safeParse({
          IAM_ACCOUNT_SETUP_URL: url,
        }).success,
      ).toBe(false);
    }
  });

  test('validates presence lease TTL and MongoDB URI format', () => {
    expect(
      envSchema.safeParse({
        IAM_PRESENCE_LEASE_TTL_SECONDS: 0,
      }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({
        IAM_PRESENCE_LEASE_TTL_SECONDS: -1,
      }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({
        MONGODB_URI: 'mongodb://127.0.0.1:27017',
      }).success,
    ).toBe(true);
    expect(
      envSchema.safeParse({
        MONGODB_URI: 'mongodb+srv://cluster.example.test',
      }).success,
    ).toBe(true);
    expect(
      envSchema.safeParse({
        MONGODB_URI: 'http://127.0.0.1:27017',
      }).success,
    ).toBe(false);
  });

  /** It requires signing and verification keys to be configured as a pair. */
  test('rejects an incomplete JWT key pair', () => {
    const result = envSchema.safeParse({
      IAM_JWT_PRIVATE_KEY: 'private-key',
    });

    expect(result.success).toBe(false);
  });

  /** It requires an explicit compatibility decision before enabling cross-site cookie behavior. */
  test('rejects SameSite=None until browser compatibility is validated', () => {
    expect(
      envSchema.safeParse({
        IAM_BROWSER_COOKIE_SAME_SITE: 'none',
      }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({
        IAM_BROWSER_COOKIE_SAME_SITE: 'none',
        IAM_BROWSER_CROSS_SITE_COMPATIBILITY_VALIDATED: 'true',
      }).success,
    ).toBe(true);
  });

  /** It requires exact origins and a dedicated CSRF secret whenever browser CORS is enabled. */
  test('validates browser authentication origins and CSRF secret', () => {
    expect(
      envSchema.safeParse({
        IAM_BROWSER_ALLOWED_ORIGINS: 'https://dashboard.example.test/path',
      }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({
        IAM_BROWSER_ALLOWED_ORIGINS: 'https://dashboard.example.test',
      }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({
        IAM_BROWSER_ALLOWED_ORIGINS: 'https://dashboard.example.test',
        IAM_BROWSER_CSRF_SECRET: 'a-dedicated-secret-at-least-32-characters',
      }).success,
    ).toBe(true);
  });

  test('treats empty optional Fleet bootstrap variables as unset defaults', () => {
    const config = envSchema.parse({
      INGRESS_CA_CERTIFICATE_FILE: '',
      FLEET_BOOTSTRAP_PUBLIC_ORIGIN: '',
      FLEET_BOOTSTRAP_OPAMP_ENDPOINT: '   ',
      FLEET_BOOTSTRAP_OTLP_ENDPOINT: '',
      FLEET_BOOTSTRAP_CORE_ORIGIN: '',
      FLEET_BOOTSTRAP_AGENT_VERSION: '',
      FLEET_BOOTSTRAP_AGENT_REPO: '',
      FLEET_BOOTSTRAP_DEFAULT_ENV: '',
    });

    expect(config.INGRESS_CA_CERTIFICATE_FILE).toBeUndefined();
    expect(config.FLEET_BOOTSTRAP_PUBLIC_ORIGIN).toBeUndefined();
    expect(config.FLEET_BOOTSTRAP_OPAMP_ENDPOINT).toBeUndefined();
    expect(config.FLEET_BOOTSTRAP_OTLP_ENDPOINT).toBeUndefined();
    expect(config.FLEET_BOOTSTRAP_CORE_ORIGIN).toBeUndefined();
    expect(config.FLEET_BOOTSTRAP_AGENT_VERSION).toBe('v0.2.1');
    expect(config.FLEET_BOOTSTRAP_AGENT_REPO).toBe('AR-IMMS/telemetry-agent');
    expect(config.FLEET_BOOTSTRAP_DEFAULT_ENV).toBe('prod');
  });

  test('validates optional NATS_URL protocol and treats empty values as unset', () => {
    expect(envSchema.parse({}).NATS_URL).toBeUndefined();
    expect(envSchema.parse({ NATS_URL: '   ' }).NATS_URL).toBeUndefined();
    expect(
      envSchema.parse({ NATS_URL: 'nats://127.0.0.1:4222' }).NATS_URL,
    ).toBe('nats://127.0.0.1:4222');
    expect(
      envSchema.parse({ NATS_URL: 'tls://nats.internal:4222' }).NATS_URL,
    ).toBe('tls://nats.internal:4222');
    expect(
      envSchema.safeParse({ NATS_URL: 'http://127.0.0.1:4222' }).success,
    ).toBe(false);
  });
});

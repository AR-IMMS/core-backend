import z from 'zod';

const optionalNonEmpty = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(
    (value: unknown) =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    schema.optional(),
  );

const defaultWhenEmpty = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(
    (value: unknown) =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    schema,
  );

export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'staging', 'production'])
      .default('development'),

    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    APP_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    SECRET_PROVIDER_DRIVER: z.enum(['env', 'vault']).default('env'),
    SECRET_FILES_DIR: optionalNonEmpty(z.string().trim().min(1)),
    TELEGRAM_BOT_TOKEN: optionalNonEmpty(z.string().trim().min(1)),
    TELEGRAM_API_BASE_URL: optionalNonEmpty(z.string().trim().url()),
    MONITORING_GRAFANA_WEBHOOK_TOKEN: z.string().trim().min(16).optional(),
    GRAFANA_BASE_URL: optionalNonEmpty(z.string().trim().url()),
    GRAFANA_PUBLIC_BASE_URL: optionalNonEmpty(z.string().trim().url()),
    GRAFANA_API_TOKEN: optionalNonEmpty(z.string().trim().min(1)),
    GRAFANA_ADMIN_USER: optionalNonEmpty(z.string().trim().min(1)),
    GRAFANA_ADMIN_PASSWORD: optionalNonEmpty(z.string().trim().min(1)),
    GRAFANA_REQUEST_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(60_000)
      .default(10_000),
    MONITORING_SRE_AGENT_TOKEN: z.string().trim().min(16).optional(),
    INCIDENT_AUTO_INVESTIGATION_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    SRE_AGENT_BASE_URL: z.string().trim().url().optional(),
    CORE_CALLBACK_BASE_URL: optionalNonEmpty(z.string().trim().url()),
    SRE_AGENT_DISPATCH_TOKEN: z.string().trim().min(16).optional(),
    INCIDENT_INVESTIGATION_SUBMISSION_KEY: z.string().trim().min(32).optional(),
    INCIDENT_INVESTIGATION_TIMEOUT_SECONDS: z.coerce
      .number()
      .int()
      .min(10)
      .max(3600)
      .default(180),
    INCIDENT_CORRELATION_WINDOW_SECONDS: z.coerce
      .number()
      .int()
      .min(10)
      .max(86_400)
      .default(300),
    FLEET_MANAGER_GRPC_TARGET: z
      .string()
      .trim()
      .min(1)
      .refine(
        isValidGrpcTarget,
        'FLEET_MANAGER_GRPC_TARGET must be a valid host:port without scheme, path, or credentials',
      )
      .optional(),
    FLEET_CLIENT_CERTIFICATE: z.string().min(1).optional(),
    FLEET_CLIENT_KEY: z.string().min(1).optional(),
    FLEET_CA_CERTIFICATE: z.string().min(1).optional(),
    FLEET_CLIENT_CERTIFICATE_FILE: z.string().min(1).optional(),
    FLEET_CLIENT_KEY_FILE: z.string().min(1).optional(),
    FLEET_CA_CERTIFICATE_FILE: z.string().min(1).optional(),
    INGRESS_CA_CERTIFICATE_FILE: optionalNonEmpty(z.string().trim().min(1)),
    FLEET_BOOTSTRAP_PUBLIC_ORIGIN: optionalNonEmpty(z.string().trim().url()),
    FLEET_BOOTSTRAP_OPAMP_ENDPOINT: optionalNonEmpty(z.string().trim().min(1)),
    FLEET_BOOTSTRAP_OTLP_ENDPOINT: optionalNonEmpty(z.string().trim().url()),
    FLEET_BOOTSTRAP_CORE_ORIGIN: optionalNonEmpty(z.string().trim().url()),
    FLEET_BOOTSTRAP_AGENT_VERSION: defaultWhenEmpty(
      z
        .string()
        .trim()
        .regex(/^v[0-9]+\.[0-9]+\.[0-9]+([-.][A-Za-z0-9.]+)?$/)
        .default('v0.2.1'),
    ),
    FLEET_BOOTSTRAP_AGENT_REPO: defaultWhenEmpty(
      z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)
        .default('AR-IMMS/telemetry-agent'),
    ),
    FLEET_BOOTSTRAP_DEFAULT_ENV: defaultWhenEmpty(
      z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9._-]+$/)
        .default('prod'),
    ),
    FLEET_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
    FLEET_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
    FLEET_MAX_RETRY_DELAY_MS: z.coerce
      .number()
      .int()
      .positive()
      .max(5_000)
      .default(1_000),

    // Optional until the Ticket integration module is composed. Its provider
    // validates the complete configuration without exposing credential values.
    TICKET_API_ENABLED: z.enum(['true', 'false']).optional(),
    ZAMMAD_TICKET_CUSTOMER_ID: z.string().optional(),
    ZAMMAD_SERVICE_USER_ID: z.string().optional(),
    ZAMMAD_NON_HUMAN_USER_IDS: z.string().optional(),
    ZAMMAD_INSTANCE_KEY: z.string().optional(),
    ZAMMAD_PRIVATE_HTTP_ORIGIN: z.string().optional(),
    ZAMMAD_BASE_URL: z.string().optional(),
    ZAMMAD_API_TOKEN: z.string().optional(),
    ZAMMAD_EXPECTED_GROUP_ID: z.string().optional(),
    ZAMMAD_READ_TIMEOUT_MS: z.string().optional(),

    IAM_PRESENCE_LEASE_TTL_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(90),

    IAM_JWT_PRIVATE_KEY: z.string().trim().min(1).optional(),
    IAM_JWT_PUBLIC_KEY: z.string().trim().min(1).optional(),
    IAM_JWT_ISSUER: z.string().trim().min(1).default('core-backend'),
    IAM_JWT_AUDIENCE: z.string().trim().min(1).default('ar-imms-clients'),
    IAM_ACCESS_TOKEN_TTL_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(900),
    IAM_REFRESH_SESSION_TTL_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(604_800),
    IAM_LOGIN_RATE_LIMIT_PER_MINUTE: z.coerce
      .number()
      .int()
      .positive()
      .default(5),
    IAM_REFRESH_RATE_LIMIT_PER_MINUTE: z.coerce
      .number()
      .int()
      .positive()
      .default(30),
    IAM_BROWSER_ALLOWED_ORIGINS: z.string().default(''),
    IAM_BROWSER_COOKIE_SAME_SITE: z.enum(['lax', 'none']).default('lax'),
    TICKET_EVIDENCE_DIRECTORY: z.string().min(1).optional(),
    TICKET_EVIDENCE_SIGNING_KEY: z.string().min(32).optional(),
    IAM_BROWSER_CSRF_SECRET: z.string().min(32).optional(),
    IAM_BROWSER_CROSS_SITE_COMPATIBILITY_VALIDATED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),

    IAM_BOOTSTRAP_USER_ID: z.string().trim().min(1).optional(),
    IAM_BOOTSTRAP_USERNAME: z.string().trim().min(1).optional(),
    IAM_BOOTSTRAP_EMAIL: z.string().trim().email().optional(),
    IAM_BOOTSTRAP_PASSWORD: z.string().min(12).optional(),

    MAIL_DRIVER: z.enum(['disabled', 'smtp', 'resend']).default('disabled'),
    MAIL_FROM: z.string().trim().min(1).optional(),
    MAIL_SMTP_HOST: z.string().trim().min(1).optional(),
    MAIL_SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    MAIL_SMTP_SECURE: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional(),
    MAIL_SMTP_USER: z.string().trim().min(1).optional(),
    MAIL_SMTP_PASSWORD: z.string().min(1).optional(),
    MAIL_API_KEY: z.string().trim().min(1).optional(),
    MAIL_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
    IAM_ACCOUNT_SETUP_URL: z
      .string()
      .trim()
      .url()
      .refine((value) => {
        const url = new URL(value);
        const localHttpUrl =
          url.protocol === 'http:' &&
          (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
        return (
          (url.protocol === 'https:' || localHttpUrl) &&
          !url.username &&
          !url.password &&
          !url.hash
        );
      }, 'IAM_ACCOUNT_SETUP_URL must use HTTPS (or local HTTP) without credentials or fragment')
      .optional(),
    IAM_SETUP_TOKEN_ENCRYPTION_KEY: z
      .string()
      .regex(/^[A-Fa-f0-9]{64}$/)
      .optional(),
    IAM_SETUP_TOKEN_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(300)
      .max(604_800)
      .default(86_400),
    IAM_ACCOUNT_SETUP_RATE_LIMIT_PER_MINUTE: z.coerce
      .number()
      .int()
      .positive()
      .default(10),

    MONGODB_URI: z
      .string()
      .trim()
      .min(1, 'MONGODB_URI must not be empty')
      .refine(
        (value) => /^mongodb(?:\+srv)?:\/\//.test(value),
        'MONGODB_URI must use mongodb:// or mongodb+srv://',
      )
      .optional(),

    MONGODB_DB_NAME: z.string().trim().min(1).default('ar_imms_core'),

    // OpenTelemetry configurations
    OTEL_SERVICE_NAME: z.string().trim().min(1).default('core-backend'),

    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: z.preprocess(
      (value: unknown) =>
        typeof value === 'string' && value.trim() === '' ? undefined : value,
      z.string().trim().url().optional(),
    ),

    // NATS JetStream configuration (Fleet async events)
    NATS_URL: z.preprocess(
      (value: unknown) =>
        typeof value === 'string' && value.trim() === '' ? undefined : value,
      z
        .string()
        .trim()
        .refine(
          (value) => /^((?:nats|tls):\/\/)[^\s]+$/.test(value),
          'NATS_URL must start with nats:// or tls://',
        )
        .optional(),
    ),

    // Restate orchestration configuration
    RESTATE_INGRESS_URL: z
      .string()
      .trim()
      .url()
      .default('http://127.0.0.1:8080'),

    RESTATE_HOST_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),

    RESTATE_HOST_ADDRESS: z.string().trim().min(1).default('127.0.0.1'),

    RESTATE_HOST_PORT: z.coerce.number().int().min(1).max(65535).default(9080),

    RESTATE_SHUTDOWN_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .positive()
      .default(10_000),

    RESTATE_IDENTITY_KEYS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((key) => key.trim())
          .filter(Boolean),
      ),

    RESTATE_ALLOW_UNSIGNED_REQUESTS: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),

    // Scheduling & Scheduling Proposal Agent configuration
    SCHEDULING_DC_TIMEZONE: defaultWhenEmpty(
      z.string().trim().min(1).default('Asia/Ho_Chi_Minh'),
    ),
    SCHEDULING_AGENT_URL: z.preprocess(
      (value: unknown) =>
        typeof value === 'string' && value.trim() === '' ? undefined : value,
      z.string().trim().url().optional(),
    ),
    SCHEDULING_AGENT_TOKEN: z.preprocess(
      (value: unknown) =>
        typeof value === 'string' && value.trim() === '' ? undefined : value,
      z.string().trim().min(1).optional(),
    ),
    SCHEDULING_AGENT_CALLBACK_BASE_URL: z.preprocess(
      (value: unknown) =>
        typeof value === 'string' && value.trim() === '' ? undefined : value,
      z.string().trim().url().optional(),
    ),
    SCHEDULING_RESTATE_SUBMISSION_KEY: z.preprocess(
      (value: unknown) =>
        typeof value === 'string' && value.trim() === '' ? undefined : value,
      z.string().trim().min(1).optional(),
    ),
    SCHEDULING_PROPOSAL_TTL_MINUTES: z.coerce
      .number()
      .int()
      .positive()
      .default(1440),
    SCHEDULING_PROPOSAL_TIMEOUT_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(120),
  })
  .superRefine((env, context) => {
    const emailEnabled = env.MAIL_DRIVER !== 'disabled';
    if (env.MAIL_DRIVER === 'smtp' && !env.MAIL_SMTP_HOST) {
      context.addIssue({
        code: 'custom',
        path: ['MAIL_SMTP_HOST'],
        message: 'SMTP delivery requires MAIL_SMTP_HOST',
      });
    }
    if (Boolean(env.MAIL_SMTP_USER) !== Boolean(env.MAIL_SMTP_PASSWORD)) {
      context.addIssue({
        code: 'custom',
        path: ['MAIL_SMTP_USER'],
        message:
          'MAIL_SMTP_USER and MAIL_SMTP_PASSWORD must be configured together',
      });
    }
    if (emailEnabled && !env.MAIL_FROM) {
      context.addIssue({
        code: 'custom',
        path: ['MAIL_FROM'],
        message: 'Outbound email requires MAIL_FROM',
      });
    }
    if (env.MAIL_DRIVER === 'resend' && !env.MAIL_API_KEY) {
      context.addIssue({
        code: 'custom',
        path: ['MAIL_API_KEY'],
        message: 'Resend delivery requires MAIL_API_KEY',
      });
    }
    if (emailEnabled && !env.IAM_ACCOUNT_SETUP_URL) {
      context.addIssue({
        code: 'custom',
        path: ['IAM_ACCOUNT_SETUP_URL'],
        message: 'Email setup delivery requires IAM_ACCOUNT_SETUP_URL',
      });
    }
    if (emailEnabled && !env.IAM_SETUP_TOKEN_ENCRYPTION_KEY) {
      context.addIssue({
        code: 'custom',
        path: ['IAM_SETUP_TOKEN_ENCRYPTION_KEY'],
        message: 'Email setup delivery requires IAM_SETUP_TOKEN_ENCRYPTION_KEY',
      });
    }
    const inlineCertificate = Boolean(env.FLEET_CLIENT_CERTIFICATE);
    const inlineKey = Boolean(env.FLEET_CLIENT_KEY);
    const fileCertificate = Boolean(env.FLEET_CLIENT_CERTIFICATE_FILE);
    const fileKey = Boolean(env.FLEET_CLIENT_KEY_FILE);
    const hasInlineCredentials = inlineCertificate || inlineKey;
    const hasFileCredentials = fileCertificate || fileKey;

    if (inlineCertificate !== inlineKey || fileCertificate !== fileKey) {
      context.addIssue({
        code: 'custom',
        path: ['FLEET_CLIENT_CERTIFICATE'],
        message:
          'FLEET_CLIENT_CERTIFICATE and FLEET_CLIENT_KEY must be configured together',
      });
    }
    if (hasInlineCredentials && hasFileCredentials) {
      context.addIssue({
        code: 'custom',
        path: ['FLEET_CLIENT_CERTIFICATE'],
        message:
          'Configure Fleet client credentials either inline or as files, not both',
      });
    }
    if (env.FLEET_CA_CERTIFICATE && env.FLEET_CA_CERTIFICATE_FILE) {
      context.addIssue({
        code: 'custom',
        path: ['FLEET_CA_CERTIFICATE'],
        message: 'Configure only one Fleet CA certificate source',
      });
    }
    if (
      env.FLEET_MANAGER_GRPC_TARGET &&
      !((inlineCertificate && inlineKey) || (fileCertificate && fileKey))
    ) {
      context.addIssue({
        code: 'custom',
        path: ['FLEET_MANAGER_GRPC_TARGET'],
        message:
          'Fleet integration requires FLEET_CLIENT_CERTIFICATE and FLEET_CLIENT_KEY',
      });
    }
    const browserOrigins = env.IAM_BROWSER_ALLOWED_ORIGINS.split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    for (const origin of browserOrigins) {
      try {
        const parsed = new URL(origin);
        const localHttpOrigin =
          parsed.protocol === 'http:' &&
          (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
        if (
          parsed.origin !== origin ||
          (parsed.protocol !== 'https:' && !localHttpOrigin)
        ) {
          throw new Error(
            'origin must be an exact HTTPS origin (or local HTTP origin for development)',
          );
        }
      } catch {
        context.addIssue({
          code: 'custom',
          path: ['IAM_BROWSER_ALLOWED_ORIGINS'],
          message:
            'IAM_BROWSER_ALLOWED_ORIGINS must contain comma-separated exact HTTPS origins',
        });
        break;
      }
    }
    if (browserOrigins.length > 0 && !env.IAM_BROWSER_CSRF_SECRET) {
      context.addIssue({
        code: 'custom',
        path: ['IAM_BROWSER_CSRF_SECRET'],
        message:
          'Browser authentication origins require IAM_BROWSER_CSRF_SECRET',
      });
    }
    if (
      env.IAM_BROWSER_COOKIE_SAME_SITE === 'none' &&
      !env.IAM_BROWSER_CROSS_SITE_COMPATIBILITY_VALIDATED
    ) {
      context.addIssue({
        code: 'custom',
        path: ['IAM_BROWSER_CROSS_SITE_COMPATIBILITY_VALIDATED'],
        message:
          'Cross-site browser cookies require explicit compatibility validation',
      });
    }
    if (Boolean(env.IAM_JWT_PRIVATE_KEY) !== Boolean(env.IAM_JWT_PUBLIC_KEY)) {
      context.addIssue({
        code: 'custom',
        path: ['IAM_JWT_PRIVATE_KEY'],
        message:
          'IAM_JWT_PRIVATE_KEY and IAM_JWT_PUBLIC_KEY must be configured together',
      });
    }
    if (
      env.RESTATE_ALLOW_UNSIGNED_REQUESTS &&
      ['staging', 'production'].includes(env.NODE_ENV)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['RESTATE_ALLOW_UNSIGNED_REQUESTS'],
        message:
          'Unsigned Restate requests are not allowed in staging or production',
      });
    }
    if (env.INCIDENT_AUTO_INVESTIGATION_ENABLED) {
      if (!env.SRE_AGENT_BASE_URL) {
        context.addIssue({
          code: 'custom',
          path: ['SRE_AGENT_BASE_URL'],
          message:
            'SRE_AGENT_BASE_URL is required when auto-investigation is enabled',
        });
      }
      if (!env.SRE_AGENT_DISPATCH_TOKEN) {
        context.addIssue({
          code: 'custom',
          path: ['SRE_AGENT_DISPATCH_TOKEN'],
          message:
            'SRE_AGENT_DISPATCH_TOKEN is required when auto-investigation is enabled',
        });
      }
      if (!env.MONITORING_SRE_AGENT_TOKEN) {
        context.addIssue({
          code: 'custom',
          path: ['MONITORING_SRE_AGENT_TOKEN'],
          message:
            'MONITORING_SRE_AGENT_TOKEN is required when auto-investigation is enabled',
        });
      }
      if (!env.INCIDENT_INVESTIGATION_SUBMISSION_KEY) {
        context.addIssue({
          code: 'custom',
          path: ['INCIDENT_INVESTIGATION_SUBMISSION_KEY'],
          message:
            'INCIDENT_INVESTIGATION_SUBMISSION_KEY is required when auto-investigation is enabled',
        });
      }
    }
  });

export type EnvConfig = z.infer<typeof envSchema>;

function isValidGrpcTarget(value: string): boolean {
  if (
    !value ||
    /\s/.test(value) ||
    value.includes('://') ||
    value.includes('/') ||
    value.includes('?') ||
    value.includes('#') ||
    value.includes('@')
  ) {
    return false;
  }
  const colon = value.lastIndexOf(':');
  if (colon <= 0 || colon === value.length - 1) return false;
  const host = value.slice(0, colon);
  const portRaw = value.slice(colon + 1);
  if (!/^\d+$/.test(portRaw)) return false;
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  if (host.startsWith('[') && host.endsWith(']')) {
    return host.length > 2;
  }
  return !host.includes(':');
}

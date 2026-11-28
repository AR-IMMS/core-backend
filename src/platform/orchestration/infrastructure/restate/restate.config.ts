import { z } from 'zod';
import { ConfigService } from '@nestjs/config';

import type { EnvConfig } from '@platform/config';

/**
 * Validated configuration for Restate integration.
 *
 * Request identity verification is required unless
 * unsigned requests are explicitly enabled.
 */
export const restateConfigSchema = z
  .object({
    ingressUrl: z.url().refine((value) => {
      try {
        const url = new URL(value);

        return (
          ['http:', 'https:'].includes(url.protocol) &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash
        );
      } catch {
        return false;
      }
    }, 'Invalid Restate ingress URL'),

    hostEnabled: z.boolean().default(false),

    hostAddress: z.string().trim().min(1).default('127.0.0.1'),

    hostPort: z.number().int().min(1).max(65535).default(9080),

    shutdownTimeoutMs: z.number().int().positive().default(10_000),

    identityKeys: z
      .array(z.string().regex(/^publickeyv1_[A-Za-z0-9]+$/))
      .default([]),

    allowUnsignedRequests: z.boolean().default(false),
  })
  .superRefine((config, ctx) => {
    if (
      config.hostEnabled &&
      !config.allowUnsignedRequests &&
      config.identityKeys.length === 0
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['identityKeys'],
        message: 'Restate request identity keys are required',
      });
    }
  });

export type RestateConfig = z.infer<typeof restateConfigSchema>;

export const RESTATE_CONFIG = Symbol('orchestration.restate-config');

/**
 * Maps validated platform configuration into the
 * Restate-specific runtime configuration.
 */
export function createRestateConfig(
  config: ConfigService<EnvConfig, true>,
): RestateConfig {
  return restateConfigSchema.parse({
    ingressUrl: config.getOrThrow('RESTATE_INGRESS_URL', { infer: true }),

    hostEnabled: config.getOrThrow('RESTATE_HOST_ENABLED', { infer: true }),

    hostAddress: config.getOrThrow('RESTATE_HOST_ADDRESS', { infer: true }),

    hostPort: config.getOrThrow('RESTATE_HOST_PORT', { infer: true }),

    shutdownTimeoutMs: config.getOrThrow('RESTATE_SHUTDOWN_TIMEOUT_MS', {
      infer: true,
    }),

    identityKeys: config.getOrThrow('RESTATE_IDENTITY_KEYS', { infer: true }),

    allowUnsignedRequests: config.getOrThrow(
      'RESTATE_ALLOW_UNSIGNED_REQUESTS',
      { infer: true },
    ),
  });
}

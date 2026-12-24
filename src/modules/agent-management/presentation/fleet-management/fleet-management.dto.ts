import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_YAML_BYTES = 256 * 1024;
const MAX_NAME_CHARS = 128;
const MAX_DESCRIPTION_CHARS = 256;
const MAX_DEPLOYMENT_TARGETS = 10_000;
const MAX_POLICY_SELECTOR_KEYS = 16;
const MAX_POLICY_SELECTOR_KEY_BYTES = 64;
const MAX_POLICY_SELECTOR_VALUE_BYTES = 256;
const MAX_SNAPSHOT_ITEMS = 20;
const MAX_SNAPSHOT_BYTES = 128 * 1024;
const MAX_SNAPSHOT_TIMEOUT_MS = 10_000;
const MAX_DRAFT_YAML_BYTES = 64 * 1024;
const MAX_DIAGNOSTIC_LOG_LINES = 200;
const MAX_DIAGNOSTIC_TIMEOUT_MS = 10_000;

function utf8ByteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function unicodeCodePointLength(value: string): number {
  return Array.from(value).length;
}

function optionalBoundedInt(min: number, max?: number) {
  const numSchema =
    max === undefined
      ? z.coerce.number().int().min(min)
      : z.coerce.number().int().min(min).max(max);
  return z.preprocess(
    (value) => (value === '' ? undefined : value),
    numSchema.optional(),
  );
}

function nonEmptyUtf8Yaml(maxBytes: number, fieldName: string) {
  return z
    .string()
    .refine((v) => v.trim().length > 0, {
      message: `${fieldName} is required`,
    })
    .refine((v) => utf8ByteLength(v) <= maxBytes, {
      message: `${fieldName} exceeds max size of ${maxBytes} bytes`,
    });
}

const boundedCursor = z.string().trim().min(1).max(256).optional();
const boundedLimit = optionalBoundedInt(1, 100);
const boundedName = z
  .string()
  .trim()
  .refine((v) => unicodeCodePointLength(v) >= 1, {
    message: `name must be between 1 and ${MAX_NAME_CHARS} characters`,
  })
  .refine((v) => unicodeCodePointLength(v) <= MAX_NAME_CHARS, {
    message: `name exceeds ${MAX_NAME_CHARS} characters`,
  })
  .optional();
const boundedDescription = z
  .string()
  .trim()
  .refine((v) => unicodeCodePointLength(v) <= MAX_DESCRIPTION_CHARS, {
    message: `description exceeds ${MAX_DESCRIPTION_CHARS} characters`,
  })
  .optional();
const boundedPolicySelector = z.record(z.string(), z.string()).refine(
  (value) => {
    const entries = Object.entries(value);
    if (entries.length > MAX_POLICY_SELECTOR_KEYS) return false;
    return entries.every(([k, v]) => {
      const tk = k.trim();
      const tv = v.trim();
      return (
        tk.length > 0 &&
        tv.length > 0 &&
        utf8ByteLength(tk) <= MAX_POLICY_SELECTOR_KEY_BYTES &&
        utf8ByteLength(tv) <= MAX_POLICY_SELECTOR_VALUE_BYTES
      );
    });
  },
  {
    message:
      'selector must have at most 16 entries with trimmed keys 1..64 bytes and values 1..256 bytes',
  },
);

export class AgentIdParamsDto extends createZodDto(
  z.object({ agentId: z.string().regex(CANONICAL_UUID) }).strict(),
) {}

export class RevisionIdParamsDto extends createZodDto(
  z.object({ revisionId: z.string().regex(CANONICAL_UUID) }).strict(),
) {}

export class ConfigIdParamsDto extends createZodDto(
  z.object({ configId: z.string().regex(CANONICAL_UUID) }).strict(),
) {}

export class TemplateIdParamsDto extends createZodDto(
  z.object({ templateId: z.string().trim().min(1).max(128) }).strict(),
) {}

export class DeploymentIdParamsDto extends createZodDto(
  z.object({ deploymentId: z.string().regex(CANONICAL_UUID) }).strict(),
) {}

export class DeploymentTargetParamsDto extends createZodDto(
  z
    .object({
      deploymentId: z.string().regex(CANONICAL_UUID),
      agentId: z.string().regex(CANONICAL_UUID),
    })
    .strict(),
) {}

export class PolicyIdParamsDto extends createZodDto(
  z.object({ policyId: z.string().regex(CANONICAL_UUID) }).strict(),
) {}

const branchGuardFields = {
  field_abac: z.unknown().optional(),
  yaml_field_policy: z.unknown().optional(),
  org_id: z.unknown().optional(),
  tenant_id: z.unknown().optional(),
};

export class CreateRevisionBodyDto extends createZodDto(
  z
    .object({
      raw_yaml: nonEmptyUtf8Yaml(MAX_YAML_BYTES, 'raw_yaml'),
      name: boundedName,
      description: boundedDescription,
      ...branchGuardFields,
    })
    .strict(),
) {}

export class ListRevisionsQueryDto extends createZodDto(
  z
    .object({
      cursor: boundedCursor,
      limit: boundedLimit,
      source: z.enum(['RAW_YAML', 'COMPOSER']).optional(),
      ...branchGuardFields,
    })
    .strict(),
) {}

const boundedComposerJson = z.union([
  z
    .string()
    .min(2)
    .refine((v) => utf8ByteLength(v) <= MAX_YAML_BYTES, {
      message: `composer_json exceeds max size of ${MAX_YAML_BYTES} bytes`,
    }),
  z
    .record(z.string(), z.unknown())
    .refine((v) => utf8ByteLength(JSON.stringify(v)) <= MAX_YAML_BYTES, {
      message: `composer_json exceeds max size of ${MAX_YAML_BYTES} bytes`,
    }),
]);

const boundedChangeNote = z
  .string()
  .trim()
  .refine((v) => unicodeCodePointLength(v) <= MAX_DESCRIPTION_CHARS, {
    message: `change_note exceeds ${MAX_DESCRIPTION_CHARS} characters`,
  })
  .optional();

export class ListConfigurationsQueryDto extends createZodDto(
  z
    .object({
      cursor: boundedCursor,
      limit: boundedLimit,
      platform: z.enum(['linux', 'windows']).optional(),
      source: z.enum(['RAW_YAML', 'COMPOSER']).optional(),
      search: z
        .string()
        .trim()
        .refine((v) => unicodeCodePointLength(v) >= 1, {
          message: 'search must not be empty',
        })
        .refine((v) => unicodeCodePointLength(v) <= MAX_NAME_CHARS, {
          message: `search exceeds ${MAX_NAME_CHARS} characters`,
        })
        .optional(),
      ...branchGuardFields,
    })
    .strict(),
) {}

export class CreateConfigurationBodyDto extends createZodDto(
  z
    .object({
      name: z
        .string()
        .trim()
        .refine((v) => unicodeCodePointLength(v) >= 1, {
          message: `name must be between 1 and ${MAX_NAME_CHARS} characters`,
        })
        .refine((v) => unicodeCodePointLength(v) <= MAX_NAME_CHARS, {
          message: `name exceeds ${MAX_NAME_CHARS} characters`,
        }),
      description: boundedDescription,
      platform: z.enum(['linux', 'windows']),
      change_note: boundedChangeNote,
      raw_yaml: nonEmptyUtf8Yaml(MAX_YAML_BYTES, 'raw_yaml').optional(),
      composer_json: boundedComposerJson.optional(),
      ...branchGuardFields,
    })
    .strict()
    .refine(
      (v) => (v.raw_yaml !== undefined) !== (v.composer_json !== undefined),
      {
        message: 'provide exactly one of raw_yaml or composer_json',
      },
    ),
) {}

export class UpdateConfigurationBodyDto extends createZodDto(
  z
    .object({
      name: boundedName,
      description: z
        .string()
        .trim()
        .refine((v) => unicodeCodePointLength(v) <= MAX_DESCRIPTION_CHARS, {
          message: `description exceeds ${MAX_DESCRIPTION_CHARS} characters`,
        })
        .nullable()
        .optional(),
      ...branchGuardFields,
    })
    .strict()
    .refine((v) => v.name !== undefined || v.description !== undefined, {
      message: 'at least one of name or description is required',
    }),
) {}

export class ListConfigurationRevisionsQueryDto extends createZodDto(
  z
    .object({
      cursor: boundedCursor,
      limit: boundedLimit,
      ...branchGuardFields,
    })
    .strict(),
) {}

export class CreateConfigurationRevisionBodyDto extends createZodDto(
  z
    .object({
      raw_yaml: nonEmptyUtf8Yaml(MAX_YAML_BYTES, 'raw_yaml').optional(),
      composer_json: boundedComposerJson.optional(),
      change_note: boundedChangeNote,
      ...branchGuardFields,
    })
    .strict()
    .refine(
      (v) => (v.raw_yaml !== undefined) !== (v.composer_json !== undefined),
      {
        message: 'provide exactly one of raw_yaml or composer_json',
      },
    ),
) {}

export class ValidateConfigBodyDto extends createZodDto(
  z
    .object({
      raw_yaml: nonEmptyUtf8Yaml(MAX_YAML_BYTES, 'raw_yaml'),
      ...branchGuardFields,
    })
    .strict(),
) {}

export class ListCatalogQueryDto extends createZodDto(
  z
    .object({
      kind: z.string().trim().min(1).max(64).optional(),
    })
    .strict(),
) {}

export class ListTemplatesQueryDto extends createZodDto(
  z
    .object({
      cursor: boundedCursor,
      limit: boundedLimit,
    })
    .strict(),
) {}

export class InstantiateTemplateBodyDto extends createZodDto(
  z
    .object({
      params: z.record(z.string(), z.unknown()).default({}),
      inherit_live: z.boolean().optional(),
      ...branchGuardFields,
    })
    .strict(),
) {}

export class InstantiateTemplateBundleBodyDto extends createZodDto(
  z
    .object({
      items: z
        .array(
          z
            .object({
              template_id: z.string().trim().min(1).max(128),
              params: z.record(z.string(), z.unknown()).default({}),
            })
            .strict(),
        )
        .min(1)
        .max(10),
      inherit_live: z.boolean().optional(),
      ...branchGuardFields,
    })
    .strict(),
) {}

export class ComposeRevisionBodyDto extends createZodDto(
  z
    .object({
      composer_json: z.union([
        z
          .string()
          .min(2)
          .refine((v) => utf8ByteLength(v) <= MAX_YAML_BYTES, {
            message: `composer_json exceeds max size of ${MAX_YAML_BYTES} bytes`,
          }),
        z
          .record(z.string(), z.unknown())
          .refine((v) => utf8ByteLength(JSON.stringify(v)) <= MAX_YAML_BYTES, {
            message: `composer_json exceeds max size of ${MAX_YAML_BYTES} bytes`,
          }),
      ]),
      dry_run: z.boolean().optional().default(false),
      name: boundedName,
      description: boundedDescription,
      two_way_sync: z.boolean().optional(),
      ...branchGuardFields,
    })
    .strict(),
) {}

export class AssignAgentBodyDto extends createZodDto(
  z
    .object({
      revision_id: z.string().regex(CANONICAL_UUID),
      ...branchGuardFields,
    })
    .strict(),
) {}

export class RollbackAgentBodyDto extends createZodDto(
  z
    .object({
      target_revision_id: z.string().regex(CANONICAL_UUID).optional(),
      ...branchGuardFields,
    })
    .strict(),
) {}

export class CreateDeploymentBodyDto extends createZodDto(
  z
    .object({
      revision_id: z.string().regex(CANONICAL_UUID),
      target_agent_ids: z
        .array(z.string().regex(CANONICAL_UUID))
        .max(MAX_DEPLOYMENT_TARGETS)
        .default([]),
      force_override: z.boolean().optional(),
      target_query: z.string().trim().min(1).max(512).optional(),
      canary_percent: z.number().int().min(0).max(50).optional(),
      strategy: z.enum(['immediate', 'canary', 'rolling']).optional(),
      scheduled_at: z.string().datetime().optional(),
      auto_rollback: z.boolean().optional(),
      wave_size: z.number().int().min(1).max(MAX_DEPLOYMENT_TARGETS).optional(),
      failure_threshold_percent: z.number().int().min(0).max(100).optional(),
      ...branchGuardFields,
    })
    .strict()
    .refine(
      (v) => v.target_agent_ids.length > 0 || v.target_query !== undefined,
      {
        message: 'target_agent_ids must contain at least one agent_id',
      },
    ),
) {}

export class ListDeploymentsQueryDto extends createZodDto(
  z
    .object({
      cursor: boundedCursor,
      limit: boundedLimit,
      status: z
        .enum([
          'IN_PROGRESS',
          'COMPLETED',
          'COMPLETED_WITH_FAILURES',
          'SCHEDULED',
          'PAUSED',
          'ROLLED_BACK',
          'CANCELLED',
        ])
        .optional(),
      config_id: z.string().regex(CANONICAL_UUID).optional(),
      revision_id: z.string().regex(CANONICAL_UUID).optional(),
    })
    .strict(),
) {}

export class ListDeploymentTargetsQueryDto extends createZodDto(
  z
    .object({
      cursor: boundedCursor,
      limit: boundedLimit,
      wave_index: optionalBoundedInt(0),
      state: z.enum(['QUEUED', 'DISPATCHED', 'SKIPPED']).optional(),
      assignment_state: z.enum(['PENDING', 'CONVERGED', 'ERROR']).optional(),
    })
    .strict(),
) {}

export class RollbackDeploymentTargetBodyDto extends createZodDto(
  z
    .object({
      atomic_all: z.boolean().optional(),
      ...branchGuardFields,
    })
    .strict(),
) {}

export class CreatePolicyBodyDto extends createZodDto(
  z
    .object({
      name: z.string().trim().min(1).max(128),
      selector: boundedPolicySelector.default({}),
      desired_revision_id: z.string().regex(CANONICAL_UUID),
      enabled: z.boolean().default(true),
      selector_cel: z.string().trim().min(1).max(512).optional(),
      priority: z.number().int().min(-1000).max(10000).optional(),
      remediation_script: z.string().optional(),
      ...branchGuardFields,
    })
    .strict()
    .refine(
      (v) => Object.keys(v.selector).length > 0 || v.selector_cel !== undefined,
      {
        message: 'either selector or selector_cel must be provided',
      },
    ),
) {}

export class ListPoliciesQueryDto extends createZodDto(
  z
    .object({
      cursor: boundedCursor,
      limit: boundedLimit,
      enabled: z
        .enum(['true', 'false'])
        .transform((v) => v === 'true')
        .optional(),
    })
    .strict(),
) {}

export class UpdatePolicyBodyDto extends createZodDto(
  z
    .object({
      name: z.string().trim().min(1).max(128).optional(),
      selector: boundedPolicySelector.optional(),
      clear_selector: z.boolean().optional(),
      desired_revision_id: z.string().regex(CANONICAL_UUID).optional(),
      enabled: z.boolean().optional(),
      selector_cel: z.string().trim().min(1).max(512).optional(),
      clear_selector_cel: z.boolean().optional(),
      priority: z.number().int().min(-1000).max(10000).optional(),
      remediation_script: z.string().optional(),
      ...branchGuardFields,
    })
    .strict(),
) {}

export class CaptureSnapshotBodyDto extends createZodDto(
  z
    .object({
      pipeline: z.string().trim().min(1).max(64).default('traces'),
      max_items: z.number().int().min(1).max(MAX_SNAPSHOT_ITEMS).optional(),
      timeout_ms: z
        .number()
        .int()
        .min(100)
        .max(MAX_SNAPSHOT_TIMEOUT_MS)
        .optional(),
      continuous_stream: z.boolean().optional(),
      persist_samples: z.boolean().optional(),
      ...branchGuardFields,
    })
    .strict(),
) {}

export class PreviewProcessorBodyDto extends createZodDto(
  z
    .object({
      signal: z.string().trim().min(1).max(32).optional(),
      snapshot_items: z
        .array(z.unknown())
        .min(1)
        .max(MAX_SNAPSHOT_ITEMS)
        .refine(
          (items) => {
            let totalBytes = 0;
            for (const item of items) {
              let serialized: string;
              if (typeof item === 'string') {
                const trimmed = item.trim();
                if (!trimmed) return false;
                try {
                  JSON.parse(trimmed);
                } catch {
                  return false;
                }
                serialized = trimmed;
              } else {
                const raw = JSON.stringify(item);
                if (raw === undefined) return false;
                serialized = raw;
              }
              totalBytes += utf8ByteLength(serialized);
              if (totalBytes > MAX_SNAPSHOT_BYTES) return false;
            }
            return true;
          },
          {
            message: `snapshot_items must be valid JSON totaling at most ${MAX_SNAPSHOT_BYTES} bytes`,
          },
        ),
      draft_processor_yaml: nonEmptyUtf8Yaml(
        MAX_DRAFT_YAML_BYTES,
        'draft_processor_yaml',
      ),
      multi_batch: z.boolean().optional(),
      ...branchGuardFields,
    })
    .strict(),
) {}

export class GetDiagnosticsQueryDto extends createZodDto(
  z
    .object({
      max_log_lines: optionalBoundedInt(1, MAX_DIAGNOSTIC_LOG_LINES),
      timeout_ms: optionalBoundedInt(100, MAX_DIAGNOSTIC_TIMEOUT_MS),
      follow_stream: z
        .enum(['true', 'false'])
        .transform((v) => v === 'true')
        .optional(),
      include_pprof: z
        .enum(['true', 'false'])
        .transform((v) => v === 'true')
        .optional(),
      remote_shell: z
        .enum(['true', 'false'])
        .transform((v) => v === 'true')
        .optional(),
    })
    .strict(),
) {}

export class RestartCollectorBodyDto extends createZodDto(
  z
    .object({
      host_reboot: z.boolean().optional(),
      upgrade_binary: z.boolean().optional(),
      target_version: z.string().max(64).optional(),
      ...branchGuardFields,
    })
    .strict(),
) {}

export class CheckCompatibilityBodyDto extends createZodDto(
  z
    .object({
      revision_id: z.string().regex(CANONICAL_UUID).optional(),
      required_components: z
        .array(
          z
            .object({
              kind: z.enum([
                'receiver',
                'processor',
                'exporter',
                'extension',
                'connector',
              ]),
              type: z.string().trim().min(1).max(128),
            })
            .strict(),
        )
        .max(256)
        .optional(),
    })
    .strict(),
) {}

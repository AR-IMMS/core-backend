import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const boundedCursor = z.string().trim().min(1).max(256).optional();
const boundedLimit = z.coerce.number().int().min(1).max(100).optional();

export class AgentIdParamsDto extends createZodDto(
  z.object({ agentId: z.string().regex(CANONICAL_UUID) }).strict(),
) {}

export class RevisionIdParamsDto extends createZodDto(
  z.object({ revisionId: z.string().regex(CANONICAL_UUID) }).strict(),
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
      raw_yaml: z
        .string()
        .min(1)
        .max(512 * 1024),
      description: z.string().max(1024).optional(),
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

export class ValidateConfigBodyDto extends createZodDto(
  z
    .object({
      raw_yaml: z
        .string()
        .min(1)
        .max(512 * 1024),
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
        z.string().min(2),
        z.record(z.string(), z.unknown()),
      ]),
      dry_run: z.boolean().optional().default(false),
      description: z.string().max(1024).optional(),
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
        .max(1000)
        .default([]),
      force_override: z.boolean().optional(),
      target_query: z.string().optional(),
      canary_percent: z.number().int().min(0).max(50).optional(),
      strategy: z.enum(['immediate', 'canary', 'rolling']).optional(),
      scheduled_at: z.string().datetime().optional(),
      auto_rollback: z.boolean().optional(),
      wave_size: z.number().int().min(1).max(1000).optional(),
      failure_threshold_percent: z.number().int().min(0).max(100).optional(),
      ...branchGuardFields,
    })
    .strict(),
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
    })
    .strict(),
) {}

export class ListDeploymentTargetsQueryDto extends createZodDto(
  z
    .object({
      cursor: boundedCursor,
      limit: boundedLimit,
      wave_index: z.coerce.number().int().min(0).optional(),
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
      selector: z.record(z.string(), z.string()).default({}),
      desired_revision_id: z.string().regex(CANONICAL_UUID),
      enabled: z.boolean().default(true),
      selector_cel: z.string().trim().max(512).optional(),
      priority: z.number().int().min(-1000).max(10000).optional(),
      remediation_script: z.string().optional(),
      ...branchGuardFields,
    })
    .strict(),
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
      selector: z.record(z.string(), z.string()).optional(),
      clear_selector: z.boolean().optional(),
      desired_revision_id: z.string().regex(CANONICAL_UUID).optional(),
      enabled: z.boolean().optional(),
      selector_cel: z.string().trim().max(512).optional(),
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
      max_items: z.number().int().min(1).max(100).optional(),
      timeout_ms: z.number().int().min(100).max(30000).optional(),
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
      snapshot_items: z.array(z.unknown()).max(20),
      draft_processor_yaml: z
        .string()
        .min(1)
        .max(128 * 1024),
      multi_batch: z.boolean().optional(),
      ...branchGuardFields,
    })
    .strict(),
) {}

export class GetDiagnosticsQueryDto extends createZodDto(
  z
    .object({
      max_log_lines: z.coerce.number().int().min(1).max(1000).optional(),
      timeout_ms: z.coerce.number().int().min(100).max(30000).optional(),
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

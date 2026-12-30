import { createZodDto, ZodValidationException } from 'nestjs-zod';
import { z, ZodError } from 'zod';

const scopeTypeSchema = z.enum(['SITE', 'ROOM', 'RACK', 'ASSET']);
const nonEmptyId = z.string().trim().min(1).max(128);
const utcDatetime = z.iso.datetime({ offset: true });

export const freezeParamsSchema = z.strictObject({
  freeze_id: z
    .string()
    .trim()
    .regex(/^frz-[A-Za-z0-9_-]+$/)
    .max(128),
});

export const windowParamsSchema = z.strictObject({
  window_id: z
    .string()
    .trim()
    .regex(/^win-[A-Za-z0-9_-]+$/)
    .max(128),
});

export const scheduleParamsSchema = z.strictObject({
  schedule_id: z
    .string()
    .trim()
    .regex(/^pms-[A-Za-z0-9_-]+$/)
    .max(128),
});

export const proposalParamsSchema = z.strictObject({
  proposal_id: z
    .string()
    .trim()
    .regex(/^prp-[A-Za-z0-9_-]+$/)
    .max(128),
});

export const reasonSchema = z.strictObject({
  reason: z.string().trim().min(1).max(2000),
});

export const guardrailOverrideSchema = z
  .strictObject({
    acknowledgement: z.literal('OVERRIDE'),
    reason: z.string().trim().min(10).max(1000),
  })
  .nullable()
  .optional();

export const updateSchedulingPolicySchema = z.strictObject({
  preferred_hours: z
    .array(
      z.strictObject({
        day_of_week: z.number().int().min(0).max(6),
        start_hhmm: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        end_hhmm: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      }),
    )
    .max(28),
  max_concurrent_windows_per_rack: z.number().int().min(1).max(50),
  default_lead_time_minutes: z.number().int().min(15).max(43200),
  proactive_scan_mode: z.enum(['DISABLED', 'SCHEDULED', 'MANUAL_ONLY']),
  proactive_scan_cron: z.string().trim().max(128).nullable().optional(),
});

export const listChangeFreezesQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(512).optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['ACTIVE', 'CANCELLED']).optional(),
  from_utc: utcDatetime.optional(),
  to_utc: utcDatetime.optional(),
});

export const createChangeFreezeSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(2000),
  scope_type: scopeTypeSchema,
  scope_ids: z.array(nonEmptyId).min(1).max(100),
  starts_at_utc: utcDatetime,
  ends_at_utc: utcDatetime,
});

export const listWindowsQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(512).optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  site_id: nonEmptyId.optional(),
  room_id: nonEmptyId.optional(),
  rack_id: nonEmptyId.optional(),
  asset_id: nonEmptyId.optional(),
  status: z.enum(['SCHEDULED', 'ACTIVE', 'COMPLETED', 'CANCELLED']).optional(),
  from_utc: utcDatetime.optional(),
  to_utc: utcDatetime.optional(),
});

export const previewWindowSchema = z.strictObject({
  scope_type: scopeTypeSchema,
  scope_ids: z.array(nonEmptyId).min(1).max(100),
  starts_at_utc: utcDatetime,
  ends_at_utc: utcDatetime,
  exclude_window_id: nonEmptyId.nullable().optional(),
});

export const createWindowSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(2000),
  scope_type: scopeTypeSchema,
  scope_ids: z.array(nonEmptyId).min(1).max(100),
  starts_at_utc: utcDatetime,
  ends_at_utc: utcDatetime,
  ticket_id: z.number().int().positive().nullable().optional(),
  incident_id: nonEmptyId.nullable().optional(),
  override: guardrailOverrideSchema,
});

export const extendWindowSchema = z.strictObject({
  new_ends_at_utc: utcDatetime,
  reason: z.string().trim().min(1).max(2000),
  override: guardrailOverrideSchema,
});

export const checklistTemplateItemSchema = z.strictObject({
  step_id: nonEmptyId.nullable().optional(),
  title: z.string().trim().min(1).max(500),
  runbook_ref: z.string().trim().min(1).max(512).nullable().optional(),
});

export const listPmSchedulesQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(512).optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED']).optional(),
});

export const createPmScheduleSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).nullable().optional(),
  scope_type: scopeTypeSchema,
  scope_ids: z.array(nonEmptyId).min(1).max(100),
  rrule: z.string().trim().min(3).max(500),
  lead_time_minutes: z.number().int().min(15).max(43200),
  duration_minutes: z.number().int().min(5).max(1440),
  overlap_policy: z.enum(['SKIP_IF_PREVIOUS_OPEN', 'ALLOW']),
  window_policy: z.enum(['NONE', 'AUTO_CREATE']),
  asset_lock_policy: z.enum(['NONE', 'LOCK_ON_START']),
  checklist_template: z.array(checklistTemplateItemSchema).max(100).default([]),
  default_business_owner_user_id: nonEmptyId,
  default_assignee_user_id: nonEmptyId,
  assignee_role: z.string().trim().min(1).max(64).nullable().optional(),
  priority_id: z.number().int().positive(),
});

export const updatePmScheduleSchema = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  rrule: z.string().trim().min(3).max(500).optional(),
  lead_time_minutes: z.number().int().min(15).max(43200).optional(),
  duration_minutes: z.number().int().min(5).max(1440).optional(),
  overlap_policy: z.enum(['SKIP_IF_PREVIOUS_OPEN', 'ALLOW']).optional(),
  window_policy: z.enum(['NONE', 'AUTO_CREATE']).optional(),
  asset_lock_policy: z.enum(['NONE', 'LOCK_ON_START']).optional(),
  status: z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED']).optional(),
});

export const listPmOccurrencesQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(512).optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  status: z
    .enum([
      'SCHEDULED',
      'MATERIALIZED',
      'BLOCKED_CONFLICT',
      'SKIPPED_OVERLAP',
      'OVERDUE',
      'COMPLETED',
    ])
    .optional(),
});

export const listProposalsQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(512).optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  status: z
    .enum([
      'GENERATING',
      'PROPOSED',
      'ABSTAINED',
      'APPROVED',
      'REJECTED',
      'EXPIRED',
      'FAILED',
    ])
    .optional(),
  trigger_source: z
    .enum(['ON_DEMAND', 'PROACTIVE_SCAN', 'PM_CONFLICT'])
    .optional(),
  incident_id: nonEmptyId.optional(),
});

export const requestProposalSchema = z.strictObject({
  target_asset_refs: z.array(nonEmptyId).min(1).max(100),
  duration_minutes: z.number().int().min(5).max(1440),
  search_from_utc: utcDatetime,
  search_to_utc: utcDatetime,
  urgency: z.enum(['ROUTINE', 'URGENT']),
  incident_id: nonEmptyId.nullable().optional(),
  ticket_id: z.number().int().positive().nullable().optional(),
});

export const triggerScanSchema = z.strictObject({
  lookback_days: z.number().int().min(1).max(90).default(14),
  horizon_days: z.number().int().min(1).max(30).default(7),
});

const guardrailFindingSchema = z.strictObject({
  code: z.enum([
    'CHANGE_FREEZE_OVERLAP',
    'REDUNDANCY_N_PLUS_1_LOSS',
    'DIRECT_SCOPE_OVERLAP',
    'BLAST_RADIUS_OVERLAP',
    'RACK_CONCURRENCY_EXCEEDED',
    'OUTSIDE_PREFERRED_HOURS',
  ]),
  severity: z.enum(['HARD_BLOCK', 'SOFT_WARNING']),
  message: z.string(),
  downstream_asset_ref: z.string().nullable(),
  conflicting_ids: z.array(z.string()),
  affected_asset_refs: z.array(z.string()),
});

export const proposalCallbackSchema = z
  .strictObject({
    schema_version: z.literal('1.0'),
    callback_mode: z
      .enum(['UPDATE_EXISTING', 'CREATE_FROM_SCAN'])
      .default('UPDATE_EXISTING'),
    proposal_id: z
      .string()
      .trim()
      .regex(/^prp-[A-Za-z0-9_-]+$/)
      .max(128),
    scan_id: nonEmptyId.nullable().optional(),
    trigger_source: z
      .enum(['ON_DEMAND', 'PROACTIVE_SCAN', 'PM_CONFLICT'])
      .nullable()
      .optional(),
    urgency: z.enum(['ROUTINE', 'URGENT']).nullable().optional(),
    target_asset_refs: z
      .array(nonEmptyId)
      .min(1)
      .max(100)
      .nullable()
      .optional(),
    event_time_utc: utcDatetime,
    ingested_time_utc: utcDatetime,
    status: z.enum(['PROPOSED', 'ABSTAINED', 'FAILED']),
    synthesis_mode: z.enum(['LLM_RAG', 'DETERMINISTIC_FALLBACK', 'ABSTAINED']),
    fallback_reason_code: z
      .enum(['LLM_NOT_CONFIGURED', 'LLM_UNAVAILABLE', 'LLM_INVALID_OUTPUT'])
      .nullable()
      .optional(),
    candidate_slots: z
      .array(
        z.strictObject({
          slot_index: z.number().int().min(0).max(2),
          starts_at_utc: utcDatetime,
          ends_at_utc: utcDatetime,
          score: z.number(),
          blast_radius_count: z.number().int().min(0),
          soft_warnings: z.array(guardrailFindingSchema),
          batch_consolidated_ids: z.array(z.string()),
        }),
      )
      .max(3),
    rationale: z.string().max(4000).nullable().optional(),
    checklist_draft: z.array(checklistTemplateItemSchema),
    citations: z.array(
      z.strictObject({
        source_id: z.string().min(1),
        title: z.string().min(1),
        excerpt: z.string().nullable().optional(),
      }),
    ),
    abstain_reason: z.string().max(2000).nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.callback_mode === 'CREATE_FROM_SCAN') {
      if (!val.scan_id) {
        ctx.addIssue({
          code: 'custom',
          path: ['scan_id'],
          message: 'scan_id is required when callback_mode is CREATE_FROM_SCAN',
        });
      }
      if (!val.target_asset_refs || val.target_asset_refs.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['target_asset_refs'],
          message:
            'target_asset_refs is required when callback_mode is CREATE_FROM_SCAN',
        });
      }
    }
  });

export const approveProposalSchema = z.strictObject({
  selected_slot_index: z.number().int().min(0).max(2),
  adjusted_starts_at_utc: utcDatetime.nullable().optional(),
  adjusted_ends_at_utc: utcDatetime.nullable().optional(),
  override: guardrailOverrideSchema,
});

export class FreezeParamsDto extends createZodDto(freezeParamsSchema) {}
export class WindowParamsDto extends createZodDto(windowParamsSchema) {}
export class ScheduleParamsDto extends createZodDto(scheduleParamsSchema) {}
export class ProposalParamsDto extends createZodDto(proposalParamsSchema) {}
export class ReasonDto extends createZodDto(reasonSchema) {}
export class UpdateSchedulingPolicyDto extends createZodDto(
  updateSchedulingPolicySchema,
) {}
export class ListChangeFreezesQueryDto extends createZodDto(
  listChangeFreezesQuerySchema,
) {}
export class CreateChangeFreezeDto extends createZodDto(
  createChangeFreezeSchema,
) {}
export class ListWindowsQueryDto extends createZodDto(listWindowsQuerySchema) {}
export class PreviewWindowDto extends createZodDto(previewWindowSchema) {}
export class CreateWindowDto extends createZodDto(createWindowSchema) {}
export class ExtendWindowDto extends createZodDto(extendWindowSchema) {}
export class ListPmSchedulesQueryDto extends createZodDto(
  listPmSchedulesQuerySchema,
) {}
export class CreatePmScheduleDto extends createZodDto(createPmScheduleSchema) {}
export class UpdatePmScheduleDto extends createZodDto(updatePmScheduleSchema) {}
export class ListPmOccurrencesQueryDto extends createZodDto(
  listPmOccurrencesQuerySchema,
) {}
export class ListProposalsQueryDto extends createZodDto(
  listProposalsQuerySchema,
) {}
export class RequestProposalDto extends createZodDto(requestProposalSchema) {}
export class TriggerScanDto extends createZodDto(triggerScanSchema) {}
export class ProposalCallbackDto extends createZodDto(proposalCallbackSchema) {}
export class ApproveProposalDto extends createZodDto(approveProposalSchema) {}

export function parseSchedulingRequest<TSchema extends z.ZodType>(
  schema: TSchema,
  value: unknown,
): z.output<TSchema> {
  try {
    return schema.parse(value);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new ZodValidationException(error);
    }
    throw error;
  }
}

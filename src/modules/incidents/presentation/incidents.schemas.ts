import { createZodDto, ZodValidationException } from 'nestjs-zod';
import { z, ZodError } from 'zod';

const incidentId = z.string().trim().min(1).max(128);

export const incidentParamsSchema = z.strictObject({
  incident_id: incidentId,
});

export const listIncidentsQuerySchema = z
  .strictObject({
    cursor: z.string().trim().min(1).max(512).optional(),
    page_size: z.coerce.number().int().min(1).max(100).default(20),
    status: z
      .enum([
        'CANDIDATE',
        'DISMISSED',
        'OPEN',
        'INVESTIGATING',
        'REMEDIATING',
        'VERIFYING',
        'RESOLVED',
        'CLOSED',
      ])
      .optional(),
    severity: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']).optional(),
    site_id: z.string().trim().min(1).max(128).optional(),
    room_id: z.string().trim().min(1).max(128).optional(),
    rack_id: z.string().trim().min(1).max(128).optional(),
    asset_ref: z.string().trim().min(1).max(256).optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    search: z.string().trim().min(1).max(128).optional(),
    sort: z
      .enum([
        'incident_id_asc',
        'opened_at_desc',
        'opened_at_asc',
        'updated_at_desc',
        'severity_desc',
      ])
      .default('incident_id_asc'),
  })
  .refine(
    ({ from, to }) =>
      !from || !to || new Date(from).getTime() <= new Date(to).getTime(),
    {
      message: 'from must be before or equal to to',
      path: ['from'],
    },
  );

export const confirmIncidentSchema = z.strictObject({
  reason: z.string().trim().max(1000).optional(),
});

export const dismissIncidentSchema = z.strictObject({
  reason: z.string().trim().min(1).max(1000),
});

export const bulkDismissIncidentsSchema = z.strictObject({
  incident_ids: z.array(incidentId).min(1).max(100),
  reason: z.string().trim().min(1).max(1000),
});

export const overrideSeveritySchema = z.strictObject({
  severity: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']),
  reason: z.string().trim().min(1).max(1000),
});

export const submitInvestigationSchema = z.strictObject({
  investigation_id: z.string().trim().min(1).max(128),
  model: z.string().trim().min(1).max(200),
  graph_version: z.string().trim().min(1).max(128).nullable().default(null),
  status: z.enum(['ok', 'degraded', 'abstain']).optional(),
  snapshot_id: z.string().trim().min(1).max(200).nullable().optional(),
  onset_at: z.string().trim().min(1).max(64).nullable().optional(),
  timeline: z
    .array(
      z.strictObject({
        asset_ref: z.string().trim().min(1).max(256),
        signal_type: z.enum(['metric', 'log', 'trace', 'event']),
        signal_name: z.string().trim().min(1).max(200),
        onset_at: z.string().trim().min(1).max(64),
        score: z.number().min(0).max(1),
        deviation: z.string().max(500),
        observed: z
          .union([z.number(), z.string().max(256)])
          .nullable()
          .optional(),
        baseline: z
          .union([z.number(), z.string().max(256)])
          .nullable()
          .optional(),
      }),
    )
    .max(50)
    .optional(),
  rag_abstained: z.boolean().optional(),
  abstain_reason: z.string().trim().max(500).nullable().optional(),
  citations: z
    .array(
      z.strictObject({
        doc_id: z.string().trim().min(1).max(256),
        title: z.string().trim().max(300).nullable().optional(),
        source_uri: z.string().trim().max(512).nullable().optional(),
        score: z.number().nullable().optional(),
      }),
    )
    .max(20)
    .optional(),
  summary: z.string().trim().max(4000).nullable().optional(),
  worklog_draft: z.string().trim().max(8000).nullable().optional(),
  release_id: z.string().trim().min(1).max(200).nullable().optional(),
  hypotheses: z.array(
    z.strictObject({
      root_asset_ref: z.string().trim().min(1).max(256),
      confidence: z.number().min(0).max(1),
      summary: z.string().trim().min(1).max(4000),
      evidence_refs: z.array(z.string().trim().min(1).max(512)),
    }),
  ),
  missing_data: z.array(
    z.strictObject({
      asset_ref: z.string().trim().min(1).max(256),
      signal: z.string().trim().min(1).max(200),
      status: z.enum(['stale', 'missing_data', 'partial']),
      staleness_s: z.number().nullable().default(null),
    }),
  ),
  checklist_draft: z.array(
    z.strictObject({
      step_id: z.string().trim().min(1).max(128),
      title: z.string().trim().min(1).max(500),
      runbook_ref: z.string().trim().min(1).max(512).nullable().default(null),
      risk: z.enum(['LOW', 'MEDIUM', 'HIGH']),
    }),
  ),
  cost: z.strictObject({
    tool_calls: z.number().int().min(0),
    prompt_tokens: z.number().int().min(0),
    completion_tokens: z.number().int().min(0),
    wall_clock_ms: z.number().int().min(0),
  }),
  generated_at: z.string().trim().min(1),
});

export const prepareTicketDraftSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(8000),
  asset_ids: z.array(z.string().trim().min(1).max(128)).optional(),
});

export const resolveIncidentSchema = z.strictObject({
  resolution_summary: z.string().trim().min(1).max(2000),
});

export const closeIncidentSchema = z.strictObject({
  closure_note: z.string().trim().max(2000).optional(),
});

export const submitFeedbackSchema = z.strictObject({
  investigation_id: z.string().trim().min(1).max(128).nullable().optional(),
  label: z.enum([
    'accurate',
    'false_positive',
    'wrong_rca',
    'unhelpful_checklist',
  ]),
  confirmed_root_cause: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .nullable()
    .optional(),
  effective_steps: z
    .array(z.string().trim().min(1).max(500))
    .max(50)
    .optional(),
  verified_by_engineer: z.boolean().default(false),
  notes: z.string().trim().max(4000).nullable().optional(),
});

export class IncidentParamsDto extends createZodDto(incidentParamsSchema) {}
export class ListIncidentsQueryDto extends createZodDto(
  listIncidentsQuerySchema,
) {}
export class ConfirmIncidentDto extends createZodDto(confirmIncidentSchema) {}
export class DismissIncidentDto extends createZodDto(dismissIncidentSchema) {}
export class BulkDismissIncidentsDto extends createZodDto(
  bulkDismissIncidentsSchema,
) {}
export class OverrideSeverityDto extends createZodDto(overrideSeveritySchema) {}
export class SubmitInvestigationDto extends createZodDto(
  submitInvestigationSchema,
) {}
export class PrepareTicketDraftDto extends createZodDto(
  prepareTicketDraftSchema,
) {}
export const failInvestigationSchema = z
  .object({
    failure_code: z.string().trim().min(1).max(128),
    message: z.string().trim().max(2000).optional(),
    retryable: z.boolean().optional(),
    failed_at: z.string().trim().max(64).optional(),
  })
  .strict();

export const investigationFailParamsSchema = z
  .object({
    incident_id: z.string().trim().min(1).max(128),
    investigation_id: z.string().trim().min(1).max(128),
  })
  .strict();

export class ResolveIncidentDto extends createZodDto(resolveIncidentSchema) {}
export class CloseIncidentDto extends createZodDto(closeIncidentSchema) {}
export class SubmitFeedbackDto extends createZodDto(submitFeedbackSchema) {}
export class FailInvestigationDto extends createZodDto(
  failInvestigationSchema,
) {}
export class InvestigationFailParamsDto extends createZodDto(
  investigationFailParamsSchema,
) {}

export function parseIncidentRequest<TSchema extends z.ZodType>(
  schema: TSchema,
  value: unknown,
  _message: string,
): z.output<TSchema> {
  void _message;
  try {
    return schema.parse(value);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new ZodValidationException(error);
    }
    throw error;
  }
}

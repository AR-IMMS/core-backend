import { createZodDto, ZodValidationException } from 'nestjs-zod';
import { z, ZodError } from 'zod';

const activityId = z.string().trim().min(1).max(128);
const stepId = z.string().trim().min(1).max(128);

export const maintenanceParamsSchema = z.strictObject({
  activity_id: activityId,
});

export const maintenanceStepParamsSchema = z.strictObject({
  activity_id: activityId,
  step_id: stepId,
});

export const listMaintenanceQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(512).optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  ticket_id: z.coerce.number().int().positive().optional(),
  incident_id: z.string().trim().min(1).max(128).optional(),
  status: z
    .enum(['PLANNED', 'IN_PROGRESS', 'COMPLETED', 'ABORTED', 'CANCELLED'])
    .optional(),
  asset_id: z.string().trim().min(1).max(128).optional(),
  schedule_id: z.string().trim().min(1).max(128).optional(),
  maintenance_window_id: z.string().trim().min(1).max(128).optional(),
});

export const createMaintenanceSchema = z.strictObject({
  ticket_id: z.number().int().positive(),
  incident_id: z.string().trim().min(1).max(128).nullable().optional(),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).nullable().optional(),
  asset_ids: z.array(z.string().trim().min(1).max(128)).max(100).default([]),
  requires_asset_lock: z.boolean().default(false),
  assigned_to: z.string().trim().min(1).max(128).nullable().optional(),
  schedule_id: z.string().trim().min(1).max(128).nullable().optional(),
  occurrence_id: z.string().trim().min(1).max(128).nullable().optional(),
  maintenance_window_id: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .nullable()
    .optional(),
  scheduled_start_at_utc: z.iso
    .datetime({ offset: true })
    .nullable()
    .optional(),
  scheduled_end_at_utc: z.iso.datetime({ offset: true }).nullable().optional(),
  due_at_utc: z.iso.datetime({ offset: true }).nullable().optional(),
  steps: z
    .array(
      z.strictObject({
        step_id: z.string().trim().min(1).max(128).optional(),
        title: z.string().trim().min(1).max(500),
        runbook_ref: z.string().trim().min(1).max(512).nullable().optional(),
      }),
    )
    .max(100)
    .optional(),
});

export const recordMaintenanceStepSchema = z.strictObject({
  status: z.enum(['PENDING', 'IN_PROGRESS', 'COMPLETED', 'SKIPPED', 'FAILED']),
  note: z.string().trim().max(2000).nullable().optional(),
});

export const completeMaintenanceSchema = z.strictObject({
  outcome: z.enum([
    'RESOLVED_CONFIRMED',
    'PARTIAL',
    'UNRESOLVED',
    'INSPECTION_ONLY',
    'NO_ACTION',
  ]),
  outcome_note: z.string().trim().max(4000).nullable().optional(),
});

export const reasonMaintenanceSchema = z.strictObject({
  reason: z.string().trim().min(1).max(2000),
});

export const verifyMaintenanceQrSchema = z.strictObject({
  qr_value: z.string().trim().min(1).max(256),
  asset_id: z.string().trim().min(1).max(128).nullable().optional(),
});

export const addMaintenanceEvidenceSchema = z.strictObject({
  ref: z.string().trim().min(1).max(1024),
  label: z.string().trim().max(256).nullable().optional(),
  media_type: z.string().trim().max(128).nullable().optional(),
  step_id: z.string().trim().min(1).max(128).nullable().optional(),
});

export class MaintenanceParamsDto extends createZodDto(
  maintenanceParamsSchema,
) {}
export class MaintenanceStepParamsDto extends createZodDto(
  maintenanceStepParamsSchema,
) {}
export class ListMaintenanceQueryDto extends createZodDto(
  listMaintenanceQuerySchema,
) {}
export class CreateMaintenanceDto extends createZodDto(
  createMaintenanceSchema,
) {}
export class RecordMaintenanceStepDto extends createZodDto(
  recordMaintenanceStepSchema,
) {}
export class CompleteMaintenanceDto extends createZodDto(
  completeMaintenanceSchema,
) {}
export class ReasonMaintenanceDto extends createZodDto(
  reasonMaintenanceSchema,
) {}
export class VerifyMaintenanceQrDto extends createZodDto(
  verifyMaintenanceQrSchema,
) {}
export class AddMaintenanceEvidenceDto extends createZodDto(
  addMaintenanceEvidenceSchema,
) {}

export function parseMaintenanceRequest<TSchema extends z.ZodType>(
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

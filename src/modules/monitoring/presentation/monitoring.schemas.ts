import { BadRequestException } from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z, ZodError } from 'zod';

const stringRecordSchema = z.record(z.string(), z.string());

export const grafanaAlertItemSchema = z
  .object({
    status: z.enum(['firing', 'resolved']),
    fingerprint: z.string().trim().min(1).max(256),
    startsAt: z.string().trim().min(1),
    endsAt: z.string().trim().optional(),
    labels: stringRecordSchema,
    annotations: stringRecordSchema.optional(),
    generatorURL: z.string().optional(),
  })
  .passthrough();

export const grafanaWebhookSchema = z
  .object({
    receiver: z.string().trim().optional(),
    status: z.enum(['firing', 'resolved']),
    alerts: z.array(grafanaAlertItemSchema),
  })
  .passthrough();

export const listAlertsQuerySchema = z
  .strictObject({
    cursor: z.string().trim().min(1).max(512).optional(),
    page_size: z.coerce.number().int().min(1).max(100).default(20),
    incident_id: z.string().trim().min(1).max(128).optional(),
    status: z.enum(['firing', 'resolved']).optional(),
    link_status: z.enum(['LINKED', 'UNRESOLVED']).optional(),
    signal_class: z
      .enum(['metric', 'log', 'trace', 'availability', 'anomaly'])
      .optional(),
    asset_ref: z.string().trim().min(1).max(256).optional(),
    suppression_state: z
      .enum(['NONE', 'ASSET_MAINTENANCE', 'SCHEDULED_WINDOW'])
      .optional(),
    suppressed: z
      .preprocess(
        (v) => (v === 'true' ? true : v === 'false' ? false : v),
        z.boolean(),
      )
      .optional(),
    site_id: z.string().trim().min(1).max(128).optional(),
    room_id: z.string().trim().min(1).max(128).optional(),
    rack_id: z.string().trim().min(1).max(128).optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    search: z.string().trim().min(1).max(128).optional(),
    sort: z
      .enum([
        'alert_id_asc',
        'last_seen_at_desc',
        'starts_at_desc',
        'severity_desc',
      ])
      .default('alert_id_asc'),
  })
  .refine(
    ({ from, to }) =>
      !from || !to || new Date(from).getTime() <= new Date(to).getTime(),
    {
      message: 'from must be before or equal to to',
      path: ['from'],
    },
  );

export class GrafanaWebhookDto extends createZodDto(grafanaWebhookSchema) {}
export class ListAlertsQueryDto extends createZodDto(listAlertsQuerySchema) {}

export const listAlertRulesQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(128).optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(50),
  state: z.enum(['ACTIVE', 'PAUSED']).optional(),
  severity: z.enum(['critical', 'high', 'medium', 'low', 'info']).optional(),
  search: z.string().trim().min(1).max(128).optional(),
});

export const alertRuleParamsSchema = z.strictObject({
  rule_uid: z.string().trim().min(1).max(64),
});

export const updateAlertRuleSchema = z
  .strictObject({
    title: z.string().trim().min(1).max(190).optional(),
    summary: z.string().trim().max(1000).nullable().optional(),
    for_duration: z
      .string()
      .trim()
      .regex(
        /^([0-9]+(ms|s|m|h|d|w))+$/,
        'for_duration must be a valid duration such as 30s, 1m30s, 5m',
      )
      .optional(),
    severity: z.enum(['critical', 'high', 'medium', 'low', 'info']).optional(),
    state: z.enum(['ACTIVE', 'PAUSED']).optional(),
    threshold: z
      .strictObject({
        operator: z.enum(['gt', 'lt', 'gte', 'lte']),
        value: z.number().finite(),
      })
      .optional(),
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'At least one field must be provided for update',
  });

export class ListAlertRulesQueryDto extends createZodDto(
  listAlertRulesQuerySchema,
) {}
export class AlertRuleParamsDto extends createZodDto(alertRuleParamsSchema) {}
export class UpdateAlertRuleDto extends createZodDto(updateAlertRuleSchema) {}

export function parseMonitoringRequest<TSchema extends z.ZodType>(
  schema: TSchema,
  value: unknown,
  message: string,
): z.output<TSchema> {
  try {
    return schema.parse(value);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new BadRequestException({ message });
    }
    throw error;
  }
}

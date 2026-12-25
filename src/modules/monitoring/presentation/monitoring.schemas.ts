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

export const listAlertsQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(512).optional(),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  incident_id: z.string().trim().min(1).max(128).optional(),
  status: z.enum(['firing', 'resolved']).optional(),
  link_status: z.enum(['LINKED', 'UNRESOLVED']).optional(),
  signal_class: z
    .enum(['metric', 'log', 'trace', 'availability', 'anomaly'])
    .optional(),
  asset_ref: z.string().trim().min(1).max(256).optional(),
  suppressed: z
    .preprocess(
      (v) => (v === 'true' ? true : v === 'false' ? false : v),
      z.boolean(),
    )
    .optional(),
});

export class GrafanaWebhookDto extends createZodDto(grafanaWebhookSchema) {}
export class ListAlertsQueryDto extends createZodDto(listAlertsQuerySchema) {}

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

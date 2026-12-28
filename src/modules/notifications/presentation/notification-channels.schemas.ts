import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  NOTIFICATION_CHANNEL_TYPES,
  NOTIFICATION_SEVERITIES,
} from '../domain/notification-channel';

const roleCodeSchema = z.enum(['IT_ADMIN', 'OPERATOR', 'TECHNICIAN']);

const recipientsSchema = z
  .object({
    emails: z.array(z.email()).max(50).optional(),
    telegram_chat_ids: z
      .array(z.string().trim().min(1).max(64))
      .max(20)
      .optional(),
    role_targets: z.array(roleCodeSchema).max(3).optional(),
  })
  .strict();

const routingSchema = z
  .object({
    event_types: z.array(z.string().trim().min(1).max(128)).max(20).optional(),
    min_severity: z.enum(NOTIFICATION_SEVERITIES).optional(),
    site_ids: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  })
  .strict();

export const createNotificationChannelSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    type: z.enum(NOTIFICATION_CHANNEL_TYPES),
    enabled: z.boolean().default(true),
    recipients: recipientsSchema.default({}),
    routing: routingSchema.default({}),
    cooldown_seconds: z.coerce.number().int().min(60).max(86400).default(900),
  })
  .strict();

export const updateNotificationChannelSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    enabled: z.boolean().optional(),
    recipients: recipientsSchema.optional(),
    routing: routingSchema.optional(),
    cooldown_seconds: z.coerce.number().int().min(60).max(86400).optional(),
  })
  .strict();

export const channelParamsSchema = z
  .object({ channel_id: z.string().trim().min(1).max(128) })
  .strict();

export const listDeliveriesQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

export class CreateNotificationChannelDto extends createZodDto(
  createNotificationChannelSchema,
) {}
export class UpdateNotificationChannelDto extends createZodDto(
  updateNotificationChannelSchema,
) {}
export class NotificationChannelParamsDto extends createZodDto(
  channelParamsSchema,
) {}
export class ListNotificationDeliveriesQueryDto extends createZodDto(
  listDeliveriesQuerySchema,
) {}

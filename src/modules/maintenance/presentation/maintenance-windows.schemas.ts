import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  MAINTENANCE_WINDOW_SCOPES,
  MAINTENANCE_WINDOW_STATUSES,
} from '../domain/maintenance-window';

export const createMaintenanceWindowSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    reason: z.string().trim().max(1000).optional(),
    scope_type: z.enum(MAINTENANCE_WINDOW_SCOPES),
    scope_id: z.string().trim().min(1).max(128),
    starts_at: z.iso.datetime({ offset: true }),
    ends_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export const updateMaintenanceWindowSchema = z
  .object({
    title: z.string().trim().min(1).max(160).optional(),
    reason: z.string().trim().max(1000).nullable().optional(),
    starts_at: z.iso.datetime({ offset: true }).optional(),
    ends_at: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

export const cancelMaintenanceWindowSchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export const listMaintenanceWindowsQuerySchema = z
  .object({
    status: z.enum(MAINTENANCE_WINDOW_STATUSES).optional(),
    scope_type: z.enum(MAINTENANCE_WINDOW_SCOPES).optional(),
    scope_id: z.string().trim().min(1).max(128).optional(),
    active_at: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

export const maintenanceWindowParamsSchema = z
  .object({ window_id: z.string().trim().min(1).max(128) })
  .strict();

export class CreateMaintenanceWindowDto extends createZodDto(
  createMaintenanceWindowSchema,
) {}
export class UpdateMaintenanceWindowDto extends createZodDto(
  updateMaintenanceWindowSchema,
) {}
export class CancelMaintenanceWindowDto extends createZodDto(
  cancelMaintenanceWindowSchema,
) {}
export class ListMaintenanceWindowsQueryDto extends createZodDto(
  listMaintenanceWindowsQuerySchema,
) {}
export class MaintenanceWindowParamsDto extends createZodDto(
  maintenanceWindowParamsSchema,
) {}

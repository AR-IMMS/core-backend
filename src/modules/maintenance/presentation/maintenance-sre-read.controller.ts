import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { PublicRoute } from '@platform/http/api';
import { createPaginatedResult } from '@platform/http/api/pagination/paginated-result';
import { MaintenanceActivityUseCases } from '../application/maintenance-activity.use-cases';
import type { MaintenanceActivityRecord } from '../domain/maintenance-activity';
import { MaintenanceSreTokenGuard } from './maintenance-sre-token.guard';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_MS = 90 * DAY_MS;

const sreMaintenanceQuerySchema = z
  .object({
    asset_id: z.string().trim().min(1).max(128).optional(),
    incident_id: z.string().trim().min(1).max(128).optional(),
    ticket_id: z.coerce.number().int().positive().optional(),
    status: z
      .enum(['PLANNED', 'IN_PROGRESS', 'COMPLETED', 'ABORTED', 'CANCELLED'])
      .optional(),
    lookback_days: z.coerce.number().int().min(1).max(90).default(30),
    from_utc: z.string().datetime().optional(),
    to_utc: z.string().datetime().optional(),
    page_size: z.coerce.number().int().min(1).max(25).default(10),
  })
  .strict();

class SreMaintenanceQueryDto extends createZodDto(sreMaintenanceQuerySchema) {}

function toCompactSreActivity(record: MaintenanceActivityRecord) {
  const completedSteps = record.steps.filter(
    (s) => s.status !== 'PENDING',
  ).length;
  return {
    activity_id: record.activityId,
    ticket_id: record.ticketId,
    incident_id: record.incidentId,
    title: record.title,
    status: record.status,
    outcome: record.outcome,
    asset_ids: record.assetIds,
    maintenance_window_id: record.maintenanceWindowId,
    scheduled_start_at_utc: record.scheduledStartAtUtc
      ? record.scheduledStartAtUtc.toISOString()
      : null,
    scheduled_end_at_utc: record.scheduledEndAtUtc
      ? record.scheduledEndAtUtc.toISOString()
      : null,
    started_at: record.startedAt ? record.startedAt.toISOString() : null,
    completed_at: record.completedAt ? record.completedAt.toISOString() : null,
    updated_at: record.updatedAt.toISOString(),
    step_progress: {
      completed: completedSteps,
      total: record.steps.length,
    },
    qr_verified_count: (record.qrVerifications ?? []).filter((q) => q.matched)
      .length,
    evidence_count: (record.evidenceRefs ?? []).length,
  };
}

/**
 * Strictly read-only, time-bounded, compact Maintenance Activity endpoint for
 * AI SRE Agent queries (BR-09). Prevents unbounded historical payloads from
 * overflowing LLM context windows.
 */
@ApiTags('Internal SRE')
@ApiBearerAuth('SreAgentToken')
@ApiUnauthorizedResponse({
  description: 'SRE Agent service token is missing or invalid.',
})
@PublicRoute()
@UseGuards(MaintenanceSreTokenGuard)
@Controller('internal/sre/maintenance-activities')
export class MaintenanceSreReadController {
  constructor(private readonly activities: MaintenanceActivityUseCases) {}

  @Get()
  @ApiOperation({
    summary:
      'Internal read-only compact Maintenance Activities for SRE Agent (default 30d window, max 25 items)',
  })
  @ApiOkResponse({ description: 'Bounded compact Maintenance Activities.' })
  @ApiBadRequestResponse({ description: 'Invalid query parameters.' })
  async list(@Query() rawQuery: SreMaintenanceQueryDto) {
    const query = sreMaintenanceQuerySchema.parse(rawQuery);
    const nowMs = Date.now();
    const toDate = query.to_utc ? new Date(query.to_utc) : new Date(nowMs);
    let fromDate = query.from_utc
      ? new Date(query.from_utc)
      : new Date(toDate.getTime() - query.lookback_days * DAY_MS);

    if (toDate.getTime() - fromDate.getTime() > MAX_RANGE_MS) {
      fromDate = new Date(toDate.getTime() - MAX_RANGE_MS);
    }

    const page = await this.activities.list({
      pageSize: query.page_size,
      assetId: query.asset_id,
      incidentId: query.incident_id,
      ticketId: query.ticket_id,
      status: query.status,
      updatedFrom: fromDate,
      updatedTo: toDate,
    });

    return createPaginatedResult(page.activities.map(toCompactSreActivity), {
      type: 'cursor',
      next_cursor: page.nextCursorActivityId,
    });
  }
}

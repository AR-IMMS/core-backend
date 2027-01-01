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
import { ChangeFreezeUseCases } from '../application/change-freeze.use-cases';
import { MaintenanceWindowUseCases } from '../application/maintenance-window.use-cases';
import { SchedulingAgentTokenGuard } from './scheduling-agent-token.guard';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_MS = 90 * DAY_MS;

const sreWindowsQuerySchema = z
  .object({
    asset_id: z.string().trim().min(1).max(128).optional(),
    rack_id: z.string().trim().min(1).max(128).optional(),
    site_id: z.string().trim().min(1).max(128).optional(),
    status: z
      .enum(['SCHEDULED', 'ACTIVE', 'COMPLETED', 'CANCELLED'])
      .optional(),
    from_utc: z.string().datetime().optional(),
    to_utc: z.string().datetime().optional(),
    page_size: z.coerce.number().int().min(1).max(25).default(10),
  })
  .strict();

class SreWindowsQueryDto extends createZodDto(sreWindowsQuerySchema) {}

const sreChangeFreezesQuerySchema = z
  .object({
    status: z.enum(['ACTIVE', 'CANCELLED']).default('ACTIVE'),
    from_utc: z.string().datetime().optional(),
    to_utc: z.string().datetime().optional(),
    page_size: z.coerce.number().int().min(1).max(20).default(10),
  })
  .strict();

class SreChangeFreezesQueryDto extends createZodDto(
  sreChangeFreezesQuerySchema,
) {}

/**
 * Strictly read-only, time-bounded, compact Scheduling endpoints for AI SRE
 * Agent queries (BR-09). Enforces bounded default windows so accumulated
 * schedules never overflow LLM context windows.
 */
@ApiTags('Internal SRE')
@ApiBearerAuth('SreAgentToken')
@ApiUnauthorizedResponse({
  description: 'SRE Agent service token is missing or invalid.',
})
@PublicRoute()
@UseGuards(SchedulingAgentTokenGuard)
@Controller('internal/sre/scheduling')
export class SchedulingSreReadController {
  constructor(
    private readonly windows: MaintenanceWindowUseCases,
    private readonly changeFreezes: ChangeFreezeUseCases,
  ) {}

  @Get('windows')
  @ApiOperation({
    summary:
      'Internal read-only compact Maintenance Windows for SRE Agent (default [now-7d, now+14d], max 25 items)',
  })
  @ApiOkResponse({ description: 'Bounded compact Maintenance Windows.' })
  @ApiBadRequestResponse({ description: 'Invalid query parameters.' })
  async listWindows(@Query() rawQuery: SreWindowsQueryDto) {
    const query = sreWindowsQuerySchema.parse(rawQuery);
    const nowMs = Date.now();
    const fromUtc = query.from_utc
      ? new Date(query.from_utc)
      : new Date(nowMs - 7 * DAY_MS);
    let toUtc = query.to_utc
      ? new Date(query.to_utc)
      : new Date(nowMs + 14 * DAY_MS);

    if (toUtc.getTime() - fromUtc.getTime() > MAX_RANGE_MS) {
      toUtc = new Date(fromUtc.getTime() + MAX_RANGE_MS);
    }

    const page = await this.windows.list({
      pageSize: query.page_size,
      assetId: query.asset_id,
      rackId: query.rack_id,
      siteId: query.site_id,
      status: query.status,
      fromUtc,
      toUtc,
    });

    const compact = page.items.map((w) => ({
      window_id: w.window_id,
      title: w.title,
      status: w.status,
      scope_type: w.scope_type,
      scope_ids: w.scope_ids,
      resolved_asset_refs: w.resolved_asset_refs.slice(0, 10),
      resolved_asset_count: w.resolved_asset_refs.length,
      starts_at_utc: w.starts_at_utc,
      ends_at_utc: w.ends_at_utc,
      suppressed_alert_count: w.suppressed_alert_count,
      incident_id: w.incident_id,
      ticket_id: w.ticket_id,
    }));

    return createPaginatedResult(compact, {
      type: 'cursor',
      next_cursor: page.nextCursor,
    });
  }

  @Get('change-freezes')
  @ApiOperation({
    summary:
      'Internal read-only Change Freezes for SRE Agent (default ACTIVE, [now-1d, now+14d], max 20 items)',
  })
  @ApiOkResponse({ description: 'Bounded compact Change Freezes.' })
  @ApiBadRequestResponse({ description: 'Invalid query parameters.' })
  async listChangeFreezes(@Query() rawQuery: SreChangeFreezesQueryDto) {
    const query = sreChangeFreezesQuerySchema.parse(rawQuery);
    const nowMs = Date.now();
    const fromUtc = query.from_utc
      ? new Date(query.from_utc)
      : new Date(nowMs - DAY_MS);
    let toUtc = query.to_utc
      ? new Date(query.to_utc)
      : new Date(nowMs + 14 * DAY_MS);

    if (toUtc.getTime() - fromUtc.getTime() > MAX_RANGE_MS) {
      toUtc = new Date(fromUtc.getTime() + MAX_RANGE_MS);
    }

    const page = await this.changeFreezes.list({
      pageSize: query.page_size,
      status: query.status,
      fromUtc,
      toUtc,
    });

    const compact = page.items.map((f) => ({
      freeze_id: f.freeze_id,
      title: f.title,
      reason: f.reason,
      status: f.status,
      scope_type: f.scope_type,
      scope_ids: f.scope_ids,
      starts_at_utc: f.starts_at_utc,
      ends_at_utc: f.ends_at_utc,
    }));

    return createPaginatedResult(compact, {
      type: 'cursor',
      next_cursor: page.nextCursor,
    });
  }
}

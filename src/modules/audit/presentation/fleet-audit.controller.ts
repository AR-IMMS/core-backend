import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FLEET_AUDIT_PRODUCER } from '@modules/agent-management/contracts';
import {
  CurrentHumanPrincipal,
  RequirePermissions,
  type AuthenticatedHumanContext,
} from '@modules/iam';
import { createPaginatedResult } from '@platform/http/api/pagination/paginated-result';
import {
  decodeAuditCursor,
  encodeAuditCursor,
  InvalidAuditCursorError,
} from '../application/audit-cursor';
import { ListAuditEventsUseCase } from '../application/list-audit-events.use-case';
import {
  formatAuditRecordsAsCef,
  formatAuditRecordsAsNdjson,
} from '../domain/audit-hash-chain';
import type { AuditRecordView } from '../domain/audit-query';

const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const fleetAuditQuerySchema = z
  .object({
    cursor: z.string().trim().min(1).max(256).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    agent_id: z.string().regex(CANONICAL_UUID).optional(),
    actor_id: z.string().trim().min(1).max(128).optional(),
    action: z.string().trim().min(1).max(128).optional(),
    revision_id: z.string().regex(CANONICAL_UUID).optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
    export: z.string().trim().min(1).max(64).optional(),
    verify_hash_chain: z.enum(['true', 'false']).optional(),
  })
  .strict();

const fleetAgentParamsSchema = z
  .object({ agentId: z.string().regex(CANONICAL_UUID) })
  .strict();

class FleetAuditQueryDto extends createZodDto(fleetAuditQuerySchema) {}
class FleetAgentAuditParamsDto extends createZodDto(fleetAgentParamsSchema) {}

@ApiTags('Fleet Audit')
@ApiBearerAuth('HumanAccessToken')
@Controller('fleet')
export class FleetAuditController {
  constructor(private readonly listEvents: ListAuditEventsUseCase) {}

  @Get('audit-events')
  @RequirePermissions('fleet:read')
  @ApiOperation({
    summary: 'List Fleet audit events across Config, Rollout, Ops & Policy',
  })
  async listFleetAuditEvents(
    @Query() query: FleetAuditQueryDto,
    @Res({ passthrough: true }) response?: Response,
    @CurrentHumanPrincipal() principal?: AuthenticatedHumanContext,
  ) {
    if (query.verify_hash_chain === 'true' || query.export !== undefined) {
      if (!principal?.effectivePermissions.includes('audit:read')) {
        throw new ForbiddenException({
          code: 'INSUFFICIENT_PERMISSIONS',
          message:
            'Audit export and hash-chain verification require audit:read permission.',
        });
      }
    }
    if (query.verify_hash_chain === 'true') {
      return this.listEvents.verifyHashChain();
    }
    if (query.export !== undefined) {
      const fmt = query.export.toLowerCase();
      if (fmt !== 'ndjson' && fmt !== 'cef') {
        throw new BadRequestException({
          code: 'INVALID_AUDIT_EXPORT_FORMAT',
          message: 'Supported export formats are ndjson and cef.',
        });
      }
      const page = await this.listEvents.execute({
        pageSize: query.limit ?? 100,
        filters: {
          producer: FLEET_AUDIT_PRODUCER,
          fleetAgentId: query.agent_id,
          actorId: query.actor_id,
          action: query.action,
          revisionId: query.revision_id,
          occurredFrom: query.from ? new Date(query.from) : undefined,
          occurredTo: query.to ? new Date(query.to) : undefined,
        },
      });
      if (fmt === 'ndjson') {
        response?.setHeader(
          'Content-Type',
          'application/x-ndjson; charset=utf-8',
        );
        response?.setHeader(
          'Content-Disposition',
          'attachment; filename="fleet-audit-events.ndjson"',
        );
        return formatAuditRecordsAsNdjson(page.items);
      }
      response?.setHeader('Content-Type', 'text/plain; charset=utf-8');
      response?.setHeader(
        'Content-Disposition',
        'attachment; filename="fleet-audit-events.cef"',
      );
      return formatAuditRecordsAsCef(page.items);
    }
    return this.executeList({
      cursor: query.cursor,
      limit: query.limit,
      fleetAgentId: query.agent_id,
      actorId: query.actor_id,
      action: query.action,
      revisionId: query.revision_id,
      from: query.from,
      to: query.to,
    });
  }

  @Get('agents/:agentId/audit-events')
  @RequirePermissions('fleet:read')
  @ApiOperation({
    summary:
      'List chronological Fleet lifecycle and operational audit events for one Agent',
  })
  async listAgentAuditEvents(
    @Param() params: FleetAgentAuditParamsDto,
    @Query() query: FleetAuditQueryDto,
  ) {
    return this.executeList({
      cursor: query.cursor,
      limit: query.limit,
      fleetAgentId: params.agentId,
      action: query.action,
      from: query.from,
      to: query.to,
    });
  }

  private async executeList(input: {
    readonly cursor?: string;
    readonly limit?: number;
    readonly fleetAgentId?: string;
    readonly actorId?: string;
    readonly action?: string;
    readonly revisionId?: string;
    readonly from?: string;
    readonly to?: string;
  }) {
    let cursor;
    try {
      cursor = input.cursor ? decodeAuditCursor(input.cursor) : undefined;
    } catch (error) {
      if (error instanceof InvalidAuditCursorError) {
        throw new BadRequestException({
          code: 'INVALID_AUDIT_CURSOR',
          message: 'Audit cursor is invalid',
        });
      }
      throw error;
    }

    const page = await this.listEvents.execute({
      pageSize: input.limit ?? 20,
      cursor,
      filters: {
        producer: FLEET_AUDIT_PRODUCER,
        fleetAgentId: input.fleetAgentId,
        actorId: input.actorId,
        action: input.action,
        revisionId: input.revisionId,
        occurredFrom: input.from ? new Date(input.from) : undefined,
        occurredTo: input.to ? new Date(input.to) : undefined,
      },
    });
    return createPaginatedResult(page.items.map(serializeAuditRecord), {
      type: 'cursor',
      next_cursor: page.nextCursor ? encodeAuditCursor(page.nextCursor) : null,
    });
  }
}

function serializeAuditRecord(record: AuditRecordView) {
  return {
    event_id: record.eventId,
    event_type: record.eventType,
    event_schema_version: record.eventVersion,
    occurred_at: record.occurredAt.toISOString(),
    recorded_at: record.recordedAt.toISOString(),
    actor: record.actor,
    action: record.action,
    resource: record.resource,
    changes: record.changes.map((change) => ({ ...change })),
    context: record.context,
  };
}

import {
  BadRequestException,
  Controller,
  Get,
  NotImplementedException,
  Param,
  Query,
} from '@nestjs/common';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FLEET_AUDIT_PRODUCER } from '@modules/agent-management/contracts';
import { RequirePermissions } from '@modules/iam';
import { createPaginatedResult } from '@platform/http/api/pagination/paginated-result';
import {
  decodeAuditCursor,
  encodeAuditCursor,
  InvalidAuditCursorError,
} from '../application/audit-cursor';
import { ListAuditEventsUseCase } from '../application/list-audit-events.use-case';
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
  async listFleetAuditEvents(@Query() query: FleetAuditQueryDto) {
    if (query.export !== undefined) {
      throw new NotImplementedException({
        code: 'EXTERNAL_SIEM_AUDIT_EXPORT_DEFERRED',
        message: 'External SIEM audit export is deferred on this trunk.',
        branchTag: 'BRANCH[G08-P02-ExternalSIEMAuditExport]',
      });
    }
    if (query.verify_hash_chain === 'true') {
      throw new NotImplementedException({
        code: 'HASH_CHAINED_AUDIT_LEDGER_DEFERRED',
        message: 'Hash-chained audit ledger is deferred on this trunk.',
        branchTag: 'BRANCH[G08-P02-HashChainedAuditLedger]',
      });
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

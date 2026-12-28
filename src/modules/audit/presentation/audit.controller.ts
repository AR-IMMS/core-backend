import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { createPaginatedResult } from '@platform/http/api/pagination/paginated-result';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { AuditRecordView } from '../domain/audit-query';
import {
  formatAuditRecordsAsCef,
  formatAuditRecordsAsNdjson,
} from '../domain/audit-hash-chain';
import { GetAuditEventUseCase } from '../application/get-audit-event.use-case';
import { ListAuditEventsUseCase } from '../application/list-audit-events.use-case';
import {
  decodeAuditCursor,
  encodeAuditCursor,
  InvalidAuditCursorError,
} from '../application/audit-cursor';
import {
  auditEventExportQuerySchema,
  auditEventListQuerySchema,
} from './audit-event-query.schema';
import { RequirePermissions } from '@modules/iam';
import { RawResponse } from '@platform/http/api';
import { z, ZodError } from 'zod';

const auditEventIdParamsSchema = z
  .object({ event_id: z.string().trim().min(1) })
  .strict();

/** Declares the query schema metadata required by the strict global validation pipe. */
class AuditEventListQueryRequestDto extends createZodDto(
  auditEventListQuerySchema,
) {}

/** Declares the streaming export query schema metadata for the strict global validation pipe. */
class AuditEventExportQueryRequestDto extends createZodDto(
  auditEventExportQuerySchema,
) {}

/** Declares the path schema metadata required by the strict global validation pipe. */
class AuditEventIdParamsDto extends createZodDto(auditEventIdParamsSchema) {}

/** Read-only HTTP endpoints for immutable Audit events. */
@Controller('audit/events')
@RequirePermissions('audit:read')
@ApiTags('Audit')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@ApiForbiddenResponse({
  description: 'The caller lacks audit:read permission.',
})
export class AuditController {
  constructor(
    private readonly listEvents: ListAuditEventsUseCase,
    private readonly getEvent: GetAuditEventUseCase,
  ) {}

  @Get()
  async list(
    @Query() rawQuery: AuditEventListQueryRequestDto,
    @Res({ passthrough: true }) response?: Response,
  ) {
    let query;
    try {
      query = auditEventListQuerySchema.parse(rawQuery);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new BadRequestException({ message: 'Invalid audit query' });
      }
      throw error;
    }
    if (query.verify_hash_chain === 'true') {
      return this.listEvents.verifyHashChain();
    }
    let cursor;
    try {
      cursor = query.cursor ? decodeAuditCursor(query.cursor) : undefined;
    } catch (error) {
      if (error instanceof InvalidAuditCursorError) {
        throw new BadRequestException('Audit cursor is invalid');
      }
      throw error;
    }
    const page = await this.listEvents.execute({
      pageSize: query.page_size,
      cursor,
      filters: {
        occurredFrom: query.occurred_from
          ? new Date(query.occurred_from)
          : undefined,
        occurredTo: query.occurred_to ? new Date(query.occurred_to) : undefined,
        actorId: query.actor_id,
        agentId: query.agent_id,
        action: query.action,
        resourceType: query.resource_type,
        resourceId: query.resource_id,
        requestId: query.request_id,
      },
    });
    if (query.export !== undefined) {
      const fmt = query.export.toLowerCase();
      if (fmt !== 'ndjson' && fmt !== 'cef') {
        throw new BadRequestException({
          code: 'INVALID_AUDIT_EXPORT_FORMAT',
          message: 'Supported export formats are ndjson and cef.',
        });
      }
      const isNdjson = fmt === 'ndjson';
      const formatted = isNdjson
        ? formatAuditRecordsAsNdjson(page.items)
        : formatAuditRecordsAsCef(page.items);
      if (isNdjson) {
        response?.setHeader(
          'Content-Type',
          'application/x-ndjson; charset=utf-8',
        );
        response?.setHeader(
          'Content-Disposition',
          'attachment; filename="audit-events.ndjson"',
        );
      } else {
        response?.setHeader('Content-Type', 'text/plain; charset=utf-8');
        response?.setHeader(
          'Content-Disposition',
          'attachment; filename="audit-events.cef"',
        );
      }
      if (response && typeof response.send === 'function') {
        response.send(formatted);
        return;
      }
      return formatted;
    }
    return createPaginatedResult(page.items.map(serializeAuditRecord), {
      type: 'cursor',
      next_cursor: page.nextCursor ? encodeAuditCursor(page.nextCursor) : null,
    });
  }

  @Get('export')
  @RawResponse()
  async exportStream(
    @Query() rawQuery: AuditEventExportQueryRequestDto,
    @Res() response: Response,
  ): Promise<void> {
    let query;
    try {
      query = auditEventExportQuerySchema.parse(rawQuery);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new BadRequestException({
          message: 'Invalid audit export query',
        });
      }
      throw error;
    }
    const isNdjson = query.format === 'ndjson';
    response.setHeader(
      'Content-Type',
      isNdjson
        ? 'application/x-ndjson; charset=utf-8'
        : 'text/plain; charset=utf-8',
    );
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="audit-events.${query.format}"`,
    );
    response.setHeader('Cache-Control', 'no-store');

    const filters = {
      occurredFrom: query.occurred_from
        ? new Date(query.occurred_from)
        : undefined,
      occurredTo: query.occurred_to ? new Date(query.occurred_to) : undefined,
      actorId: query.actor_id,
      agentId: query.agent_id,
      action: query.action,
      resourceType: query.resource_type,
      resourceId: query.resource_id,
      requestId: query.request_id,
    };

    let cursor: ReturnType<typeof decodeAuditCursor> | undefined;
    let exported = 0;
    while (exported < query.max_records) {
      const remaining = query.max_records - exported;
      const page = await this.listEvents.execute({
        pageSize: Math.min(100, remaining),
        cursor,
        filters,
      });
      if (page.items.length === 0) {
        break;
      }
      const slice =
        page.items.length > remaining
          ? page.items.slice(0, remaining)
          : page.items;
      const chunk = isNdjson
        ? formatAuditRecordsAsNdjson(slice)
        : formatAuditRecordsAsCef(slice);
      if (chunk.length > 0) {
        response.write(`${chunk}\n`);
      }
      exported += slice.length;
      if (!page.nextCursor || exported >= query.max_records) {
        break;
      }
      cursor = page.nextCursor;
    }
    response.end();
  }

  @Get(':event_id')
  async get(@Param() rawParams: AuditEventIdParamsDto) {
    const record = await this.getEvent.execute(rawParams.event_id);
    if (!record) throw new NotFoundException('Audit event not found');
    return serializeAuditRecord(record);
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

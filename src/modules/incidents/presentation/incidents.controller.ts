import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  type MessageEvent,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Sse,
  UseGuards,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Observable } from 'rxjs';
import {
  CurrentHumanPrincipal,
  RequirePermissions,
  type AuthenticatedHumanContext,
} from '@modules/iam';
import { PublicRoute, RawResponse } from '@platform/http/api';
import { createPaginatedResult } from '@platform/http/api/pagination/paginated-result';
import { IncidentEventBusService } from '../application/incident-event-bus.service';
import {
  IncidentLifecycleUseCases,
  type IncidentActor,
} from '../application/incident-lifecycle.use-cases';
import {
  serializeIncidentDetail,
  serializeIncidentSummary,
} from '../application/incident-serializer';
import type { IncidentListCursor } from '../application/incident-store.port';
import type { IncidentListSort } from '../domain/incident';
import {
  IncidentIdempotencyConflictError,
  IncidentNotFoundError,
  IncidentStateConflictError,
  IncidentValidationError,
} from '../domain/incident.errors';
import { SreAgentTokenGuard } from './sre-agent-token.guard';
import {
  BulkDismissIncidentsDto,
  bulkDismissIncidentsSchema,
  CloseIncidentDto,
  closeIncidentSchema,
  ConfirmIncidentDto,
  confirmIncidentSchema,
  DismissIncidentDto,
  dismissIncidentSchema,
  FailInvestigationDto,
  failInvestigationSchema,
  IncidentParamsDto,
  incidentParamsSchema,
  InvestigationFailParamsDto,
  investigationFailParamsSchema,
  ListIncidentsQueryDto,
  listIncidentsQuerySchema,
  OverrideSeverityDto,
  overrideSeveritySchema,
  parseIncidentRequest,
  PrepareTicketDraftDto,
  prepareTicketDraftSchema,
  ResolveIncidentDto,
  resolveIncidentSchema,
  SubmitFeedbackDto,
  submitFeedbackSchema,
  SubmitInvestigationDto,
  submitInvestigationSchema,
} from './incidents.schemas';

interface RequestWithCorrelation {
  readonly id?: string;
  readonly requestId?: string;
}

@ApiTags('Incidents')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@Controller('incidents')
export class IncidentsController {
  constructor(
    private readonly lifecycle: IncidentLifecycleUseCases,
    private readonly eventBus: IncidentEventBusService,
  ) {}

  @Get()
  @RequirePermissions('incident:read')
  @ApiOperation({ summary: 'List Incidents and Incident Candidates' })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiQuery({
    name: 'page_size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
  })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'severity', required: false, type: String })
  @ApiQuery({ name: 'site_id', required: false, type: String })
  @ApiQuery({ name: 'room_id', required: false, type: String })
  @ApiQuery({ name: 'rack_id', required: false, type: String })
  @ApiQuery({ name: 'asset_ref', required: false, type: String })
  @ApiQuery({ name: 'from', required: false, type: String })
  @ApiQuery({ name: 'to', required: false, type: String })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({
    name: 'sort',
    required: false,
    enum: [
      'incident_id_asc',
      'opened_at_desc',
      'opened_at_asc',
      'updated_at_desc',
      'severity_desc',
    ],
  })
  @ApiOkResponse({ description: 'Cursor-paginated Incidents.' })
  async list(@Query() rawQuery: ListIncidentsQueryDto) {
    const query = parseIncidentRequest(
      listIncidentsQuerySchema,
      rawQuery,
      'Invalid Incident list query',
    );
    const cursor = query.cursor
      ? decodeIncidentCursor(query.cursor, query.sort)
      : undefined;
    const page = await this.lifecycle.listIncidents({
      afterIncidentId:
        cursor?.sort === 'incident_id_asc' ? cursor.incidentId : undefined,
      cursor,
      pageSize: query.page_size,
      status: query.status,
      severity: query.severity,
      siteId: query.site_id,
      roomId: query.room_id,
      rackId: query.rack_id,
      assetRef: query.asset_ref,
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
      search: query.search,
      sort: query.sort,
    });
    const nextCursor =
      page.nextCursor ??
      (page.nextCursorIncidentId
        ? { sort: query.sort, incidentId: page.nextCursorIncidentId }
        : null);
    return createPaginatedResult(page.incidents.map(serializeIncidentSummary), {
      type: 'cursor',
      next_cursor: nextCursor ? encodeIncidentCursor(nextCursor) : null,
    });
  }

  @Post('bulk-dismiss')
  @RequirePermissions('incident:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Bulk dismiss Incident Candidates with partial-success reporting',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ description: 'Bulk dismiss result.' })
  @ApiBadRequestResponse({ description: 'Invalid bulk dismiss payload.' })
  @ApiConflictResponse({ description: 'Idempotency conflict.' })
  async bulkDismiss(
    @Body() rawBody: BulkDismissIncidentsDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const body = parseIncidentRequest(
      bulkDismissIncidentsSchema,
      rawBody,
      'Invalid bulk dismiss payload',
    );
    try {
      return await this.lifecycle.bulkDismissIncidents(
        body.incident_ids,
        body.reason,
        idempotencyKeyHeader?.trim() || undefined,
        this.humanActor(principal, request),
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Sse('stream')
  @RawResponse()
  @RequirePermissions('incident:read')
  @ApiOperation({ summary: 'SSE stream for live Incident updates' })
  @ApiHeader({ name: 'Last-Event-ID', required: false })
  streamEvents(
    @Headers('last-event-id') lastEventId: string | undefined,
  ): Observable<MessageEvent> {
    return this.eventBus.stream(lastEventId);
  }

  @Get(':incident_id')
  @RequirePermissions('incident:read')
  @ApiOperation({
    summary:
      'Get full Incident detail, alerts, blast radius, and investigations',
  })
  @ApiOkResponse({ description: 'Incident detail.' })
  @ApiNotFoundResponse({ description: 'Incident was not found.' })
  async getDetail(@Param() rawParams: IncidentParamsDto) {
    const params = parseIncidentRequest(
      incidentParamsSchema,
      rawParams,
      'Invalid incident_id parameter',
    );
    try {
      const detail = await this.lifecycle.getIncidentDetail(params.incident_id);
      return serializeIncidentDetail(
        detail.incident,
        detail.blastRadiusAssetRefs,
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post(':incident_id/confirm')
  @RequirePermissions('incident:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm Incident Candidate -> OPEN (F3-BR-05)' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ description: 'Incident confirmed.' })
  @ApiNotFoundResponse({ description: 'Incident was not found.' })
  @ApiConflictResponse({
    description: 'Invalid state or idempotency conflict.',
  })
  async confirm(
    @Param() rawParams: IncidentParamsDto,
    @Body() rawBody: ConfirmIncidentDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseIncidentRequest(
      incidentParamsSchema,
      rawParams,
      'Invalid incident_id parameter',
    );
    const body = parseIncidentRequest(
      confirmIncidentSchema,
      rawBody ?? {},
      'Invalid confirm payload',
    );
    try {
      return await this.lifecycle.confirmIncident(
        params.incident_id,
        body.reason,
        idempotencyKeyHeader?.trim() || undefined,
        this.humanActor(principal, request),
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post(':incident_id/dismiss')
  @RequirePermissions('incident:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Dismiss Incident Candidate -> DISMISSED (F3-BR-05)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ description: 'Incident dismissed.' })
  @ApiNotFoundResponse({ description: 'Incident was not found.' })
  @ApiConflictResponse({
    description: 'Invalid state or idempotency conflict.',
  })
  async dismiss(
    @Param() rawParams: IncidentParamsDto,
    @Body() rawBody: DismissIncidentDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseIncidentRequest(
      incidentParamsSchema,
      rawParams,
      'Invalid incident_id parameter',
    );
    const body = parseIncidentRequest(
      dismissIncidentSchema,
      rawBody,
      'Invalid dismiss payload',
    );
    try {
      return await this.lifecycle.dismissIncident(
        params.incident_id,
        body.reason,
        idempotencyKeyHeader?.trim() || undefined,
        this.humanActor(principal, request),
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Patch(':incident_id/severity')
  @RequirePermissions('incident:manage')
  @ApiOperation({ summary: 'Override derived Incident severity (F3-BR-06)' })
  @ApiOkResponse({ description: 'Severity updated and audited.' })
  @ApiNotFoundResponse({ description: 'Incident was not found.' })
  @ApiConflictResponse({ description: 'Incident is in a terminal state.' })
  async overrideSeverity(
    @Param() rawParams: IncidentParamsDto,
    @Body() rawBody: OverrideSeverityDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseIncidentRequest(
      incidentParamsSchema,
      rawParams,
      'Invalid incident_id parameter',
    );
    const body = parseIncidentRequest(
      overrideSeveritySchema,
      rawBody,
      'Invalid severity override payload',
    );
    try {
      return await this.lifecycle.overrideSeverity(
        params.incident_id,
        body.severity,
        body.reason,
        this.humanActor(principal, request),
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post(':incident_id/investigations')
  @PublicRoute()
  @UseGuards(SreAgentTokenGuard)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Submit read-only AI SRE investigation report' })
  @ApiCreatedResponse({ description: 'Investigation stored.' })
  @ApiBadRequestResponse({ description: 'Invalid investigation payload.' })
  @ApiNotFoundResponse({ description: 'Incident was not found.' })
  @ApiConflictResponse({ description: 'Incident state rejects investigation.' })
  async submitInvestigation(
    @Param() rawParams: IncidentParamsDto,
    @Body() rawBody: SubmitInvestigationDto,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseIncidentRequest(
      incidentParamsSchema,
      rawParams,
      'Invalid incident_id parameter',
    );
    const body = parseIncidentRequest(
      submitInvestigationSchema,
      rawBody,
      'Invalid investigation report payload',
    );
    const requestId =
      request.requestId ??
      (typeof request.id === 'string' ? request.id : undefined);
    try {
      return await this.lifecycle.submitInvestigation(
        params.incident_id,
        body,
        {
          type: 'service',
          id: 'sre-agent',
          context: requestId ? { request_id: requestId } : undefined,
        },
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post(':incident_id/investigations/:investigation_id/fail')
  @PublicRoute()
  @UseGuards(SreAgentTokenGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Report early AI SRE investigation failure and abort Restate wait immediately',
  })
  @ApiOkResponse({ description: 'Investigation failure recorded.' })
  @ApiBadRequestResponse({ description: 'Invalid failure payload.' })
  async reportInvestigationFailure(
    @Param() rawParams: InvestigationFailParamsDto,
    @Body() rawBody: FailInvestigationDto,
  ) {
    const params = parseIncidentRequest(
      investigationFailParamsSchema,
      rawParams,
      'Invalid incident_id or investigation_id parameter',
    );
    const body = parseIncidentRequest(
      failInvestigationSchema,
      rawBody,
      'Invalid investigation failure payload',
    );
    try {
      return await this.lifecycle.reportInvestigationFailureFromAgent(
        params.incident_id,
        params.investigation_id,
        body.failure_code,
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post(':incident_id/investigate')
  @RequirePermissions('incident:manage')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Queue a manual AI investigation retry (`OPEN` | `INVESTIGATING`)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiAcceptedResponse({ description: 'Investigation run queued.' })
  @ApiNotFoundResponse({ description: 'Incident was not found.' })
  @ApiConflictResponse({
    description: 'Invalid state or idempotency conflict.',
  })
  async retryInvestigation(
    @Param() rawParams: IncidentParamsDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseIncidentRequest(
      incidentParamsSchema,
      rawParams,
      'Invalid incident_id parameter',
    );
    try {
      return await this.lifecycle.retryInvestigation(
        params.incident_id,
        idempotencyKeyHeader?.trim() || undefined,
        this.humanActor(principal, request),
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post(':incident_id/feedback')
  @RequirePermissions('incident:manage')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Submit engineer feedback for an Incident investigation (knowledge flywheel)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiCreatedResponse({ description: 'Feedback event emitted.' })
  @ApiBadRequestResponse({ description: 'Invalid feedback payload.' })
  @ApiNotFoundResponse({ description: 'Incident was not found.' })
  @ApiConflictResponse({ description: 'Idempotency conflict.' })
  async submitFeedback(
    @Param() rawParams: IncidentParamsDto,
    @Body() rawBody: SubmitFeedbackDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseIncidentRequest(
      incidentParamsSchema,
      rawParams,
      'Invalid incident_id parameter',
    );
    const body = parseIncidentRequest(
      submitFeedbackSchema,
      rawBody,
      'Invalid feedback payload',
    );
    try {
      return await this.lifecycle.submitFeedback(
        params.incident_id,
        body,
        idempotencyKeyHeader?.trim() || undefined,
        this.humanActor(principal, request),
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Get(':incident_id/drafts')
  @RequirePermissions('incident:read')
  @ApiOperation({
    summary: 'List persisted Ticket Drafts for an Incident (newest first)',
  })
  @ApiOkResponse({ description: 'Persisted Ticket Drafts for Incident.' })
  @ApiNotFoundResponse({ description: 'Incident was not found.' })
  async listTicketDrafts(@Param() rawParams: IncidentParamsDto) {
    const params = parseIncidentRequest(
      incidentParamsSchema,
      rawParams,
      'Invalid incident_id parameter',
    );
    try {
      return await this.lifecycle.listTicketDrafts(params.incident_id);
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post(':incident_id/ticket-draft')
  @RequirePermissions('incident:manage')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Prepare reviewed Ticket Draft for Flow 04 creation (F3-BR-09)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiCreatedResponse({ description: 'Ticket draft created.' })
  @ApiNotFoundResponse({ description: 'Incident was not found.' })
  @ApiConflictResponse({
    description: 'Incident must be active and confirmed.',
  })
  async prepareTicketDraft(
    @Param() rawParams: IncidentParamsDto,
    @Body() rawBody: PrepareTicketDraftDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseIncidentRequest(
      incidentParamsSchema,
      rawParams,
      'Invalid incident_id parameter',
    );
    const body = parseIncidentRequest(
      prepareTicketDraftSchema,
      rawBody,
      'Invalid ticket draft payload',
    );
    try {
      return await this.lifecycle.prepareTicketDraft(
        params.incident_id,
        body,
        idempotencyKeyHeader?.trim() || undefined,
        this.humanActor(principal, request),
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post(':incident_id/resolve')
  @RequirePermissions('incident:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Resolve Incident proactively (`OPEN` | `INVESTIGATING` | `REMEDIATING` | `VERIFYING` -> `RESOLVED`, BR-11)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ description: 'Incident resolved.' })
  @ApiNotFoundResponse({ description: 'Incident was not found.' })
  @ApiConflictResponse({
    description: 'Invalid state or idempotency conflict.',
  })
  async resolve(
    @Param() rawParams: IncidentParamsDto,
    @Body() rawBody: ResolveIncidentDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseIncidentRequest(
      incidentParamsSchema,
      rawParams,
      'Invalid incident_id parameter',
    );
    const body = parseIncidentRequest(
      resolveIncidentSchema,
      rawBody,
      'Invalid resolve payload',
    );
    try {
      return await this.lifecycle.resolveIncident(
        params.incident_id,
        body.resolution_summary,
        idempotencyKeyHeader?.trim() || undefined,
        this.humanActor(principal, request),
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post(':incident_id/close')
  @RequirePermissions('incident:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Close Incident (`RESOLVED` -> `CLOSED`)' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ description: 'Incident closed.' })
  @ApiNotFoundResponse({ description: 'Incident was not found.' })
  @ApiConflictResponse({
    description: 'Invalid state or idempotency conflict.',
  })
  async close(
    @Param() rawParams: IncidentParamsDto,
    @Body() rawBody: CloseIncidentDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseIncidentRequest(
      incidentParamsSchema,
      rawParams,
      'Invalid incident_id parameter',
    );
    const body = parseIncidentRequest(
      closeIncidentSchema,
      rawBody ?? {},
      'Invalid close payload',
    );
    try {
      return await this.lifecycle.closeIncident(
        params.incident_id,
        body.closure_note,
        idempotencyKeyHeader?.trim() || undefined,
        this.humanActor(principal, request),
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  private humanActor(
    principal: AuthenticatedHumanContext,
    request: RequestWithCorrelation,
  ): IncidentActor {
    const requestId =
      request.requestId ??
      (typeof request.id === 'string' ? request.id : undefined);
    return {
      type: 'user',
      id: principal.userId,
      context: requestId ? { request_id: requestId } : undefined,
    };
  }
}

function mapDomainError(error: unknown): unknown {
  if (error instanceof IncidentNotFoundError) {
    return new NotFoundException({ message: error.message });
  }
  if (
    error instanceof IncidentStateConflictError ||
    error instanceof IncidentIdempotencyConflictError
  ) {
    return new ConflictException({ message: error.message });
  }
  if (error instanceof IncidentValidationError) {
    return new BadRequestException({ message: error.message });
  }
  return error;
}

function encodeIncidentCursor(cursor: IncidentListCursor): string {
  const payload: Record<string, unknown> = {
    sort: cursor.sort,
    incident_id: cursor.incidentId,
  };
  if (cursor.timestamp) {
    payload.ts = cursor.timestamp.toISOString();
  }
  if (cursor.severityRank !== undefined) {
    payload.rank = cursor.severityRank;
  }
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeIncidentCursor(
  cursor: string,
  expectedSort: IncidentListSort,
): IncidentListCursor {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      !('incident_id' in parsed) ||
      typeof parsed.incident_id !== 'string' ||
      parsed.incident_id.trim().length === 0
    ) {
      throw new Error('invalid cursor');
    }

    const keys = Object.keys(parsed);
    if (keys.length === 1) {
      if (expectedSort !== 'incident_id_asc') {
        throw new Error('sort mismatch');
      }
      return { sort: 'incident_id_asc', incidentId: parsed.incident_id };
    }

    const record = parsed as Record<string, unknown>;
    if (record.sort !== expectedSort) {
      throw new Error('sort mismatch');
    }

    if (expectedSort === 'incident_id_asc') {
      return { sort: expectedSort, incidentId: parsed.incident_id };
    }

    if (typeof record.ts !== 'string') {
      throw new Error('missing timestamp');
    }
    const ts = new Date(record.ts);
    if (Number.isNaN(ts.getTime())) {
      throw new Error('invalid timestamp');
    }

    if (expectedSort === 'severity_desc') {
      if (
        typeof record.rank !== 'number' ||
        !Number.isInteger(record.rank) ||
        record.rank < 1 ||
        record.rank > 4
      ) {
        throw new Error('invalid severity rank');
      }
      return {
        sort: expectedSort,
        incidentId: parsed.incident_id,
        timestamp: ts,
        severityRank: record.rank,
      };
    }

    return {
      sort: expectedSort,
      incidentId: parsed.incident_id,
      timestamp: ts,
    };
  } catch {
    throw new BadRequestException('Incident cursor is invalid');
  }
}

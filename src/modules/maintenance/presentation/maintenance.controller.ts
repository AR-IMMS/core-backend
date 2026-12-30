import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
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
import {
  CurrentHumanPrincipal,
  RequirePermissions,
  type AuthenticatedHumanContext,
} from '@modules/iam';
import { createPaginatedResult } from '@platform/http/api/pagination/paginated-result';
import {
  MaintenanceActivityUseCases,
  type MaintenanceActor,
} from '../application/maintenance-activity.use-cases';
import { serializeMaintenanceActivity } from '../application/maintenance-serializer';
import {
  MaintenanceIdempotencyConflictError,
  MaintenanceNotFoundError,
  MaintenanceStateConflictError,
  MaintenanceStepNotFoundError,
  MaintenanceTicketAccessDeniedError,
  MaintenanceTicketNotFoundError,
  MaintenanceValidationError,
} from '../domain/maintenance.errors';
import {
  AddMaintenanceEvidenceDto,
  addMaintenanceEvidenceSchema,
  CompleteMaintenanceDto,
  completeMaintenanceSchema,
  CreateMaintenanceDto,
  createMaintenanceSchema,
  ListMaintenanceQueryDto,
  listMaintenanceQuerySchema,
  MaintenanceParamsDto,
  maintenanceParamsSchema,
  MaintenanceStepParamsDto,
  maintenanceStepParamsSchema,
  parseMaintenanceRequest,
  ReasonMaintenanceDto,
  reasonMaintenanceSchema,
  RecordMaintenanceStepDto,
  recordMaintenanceStepSchema,
  VerifyMaintenanceQrDto,
  verifyMaintenanceQrSchema,
} from './maintenance.schemas';

interface RequestWithCorrelation {
  readonly id?: string;
  readonly requestId?: string;
}

@ApiTags('Maintenance Activities')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@Controller('maintenance-activities')
export class MaintenanceController {
  constructor(private readonly activities: MaintenanceActivityUseCases) {}

  @Get()
  @RequirePermissions('maintenance:read')
  @ApiOperation({ summary: 'List Ticket-driven Maintenance Activities' })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiQuery({
    name: 'page_size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
  })
  @ApiQuery({ name: 'ticket_id', required: false, type: Number })
  @ApiQuery({ name: 'incident_id', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'asset_id', required: false, type: String })
  @ApiQuery({ name: 'schedule_id', required: false, type: String })
  @ApiQuery({ name: 'maintenance_window_id', required: false, type: String })
  @ApiOkResponse({ description: 'Cursor-paginated Maintenance Activities.' })
  async list(@Query() rawQuery: ListMaintenanceQueryDto) {
    const query = parseMaintenanceRequest(
      listMaintenanceQuerySchema,
      rawQuery,
      'Invalid Maintenance Activity list query',
    );
    const afterActivityId = query.cursor
      ? decodeCursor(query.cursor)
      : undefined;
    const page = await this.activities.list({
      afterActivityId,
      pageSize: query.page_size,
      ticketId: query.ticket_id,
      incidentId: query.incident_id,
      status: query.status,
      assetId: query.asset_id,
      scheduleId: query.schedule_id,
      maintenanceWindowId: query.maintenance_window_id,
    });
    return createPaginatedResult(
      page.activities.map(serializeMaintenanceActivity),
      {
        type: 'cursor',
        next_cursor: page.nextCursorActivityId
          ? encodeCursor(page.nextCursorActivityId)
          : null,
      },
    );
  }

  @Get(':activity_id')
  @RequirePermissions('maintenance:read')
  @ApiOperation({ summary: 'Get Maintenance Activity detail' })
  @ApiOkResponse({ description: 'Maintenance Activity detail.' })
  @ApiNotFoundResponse({ description: 'Maintenance Activity was not found.' })
  async getDetail(@Param() rawParams: MaintenanceParamsDto) {
    const params = parseMaintenanceRequest(
      maintenanceParamsSchema,
      rawParams,
      'Invalid activity_id parameter',
    );
    try {
      return await this.activities.getDetail(params.activity_id);
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post()
  @RequirePermissions('maintenance:manage')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a Ticket-driven Maintenance Activity (`PLANNED`)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiCreatedResponse({ description: 'Maintenance Activity created.' })
  @ApiBadRequestResponse({ description: 'Invalid payload.' })
  @ApiConflictResponse({ description: 'Idempotency conflict.' })
  async create(
    @Body() rawBody: CreateMaintenanceDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const body = parseMaintenanceRequest(
      createMaintenanceSchema,
      rawBody,
      'Invalid Maintenance Activity payload',
    );
    try {
      return await this.activities.create(
        body,
        this.humanActor(principal, request),
        idempotencyKeyHeader?.trim() || undefined,
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post(':activity_id/start')
  @RequirePermissions('maintenance:execute')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Start Maintenance Activity (`PLANNED` -> `IN_PROGRESS`; locks assets when `requires_asset_lock=true`)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ description: 'Maintenance Activity started.' })
  @ApiNotFoundResponse({ description: 'Maintenance Activity was not found.' })
  @ApiConflictResponse({
    description: 'Invalid state transition or idempotency conflict.',
  })
  async start(
    @Param() rawParams: MaintenanceParamsDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseMaintenanceRequest(
      maintenanceParamsSchema,
      rawParams,
      'Invalid activity_id parameter',
    );
    try {
      return await this.activities.start(
        params.activity_id,
        this.humanActor(principal, request),
        idempotencyKeyHeader?.trim() || undefined,
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Patch(':activity_id/steps/:step_id')
  @RequirePermissions('maintenance:execute')
  @ApiOperation({
    summary:
      'Record checklist step execution result (`IN_PROGRESS` activities only)',
  })
  @ApiOkResponse({ description: 'Checklist step updated.' })
  @ApiNotFoundResponse({
    description: 'Maintenance Activity or step was not found.',
  })
  @ApiConflictResponse({ description: 'Activity is not IN_PROGRESS.' })
  async recordStep(
    @Param() rawParams: MaintenanceStepParamsDto,
    @Body() rawBody: RecordMaintenanceStepDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseMaintenanceRequest(
      maintenanceStepParamsSchema,
      rawParams,
      'Invalid activity_id or step_id parameter',
    );
    const body = parseMaintenanceRequest(
      recordMaintenanceStepSchema,
      rawBody,
      'Invalid step update payload',
    );
    try {
      return await this.activities.recordStep(
        params.activity_id,
        params.step_id,
        body.status,
        body.note,
        this.humanActor(principal, request),
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post(':activity_id/complete')
  @RequirePermissions('maintenance:execute')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Complete Maintenance Activity with qualified outcome (`IN_PROGRESS` -> `COMPLETED`)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ description: 'Maintenance Activity completed.' })
  @ApiNotFoundResponse({ description: 'Maintenance Activity was not found.' })
  @ApiConflictResponse({
    description: 'Invalid state transition or idempotency conflict.',
  })
  async complete(
    @Param() rawParams: MaintenanceParamsDto,
    @Body() rawBody: CompleteMaintenanceDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseMaintenanceRequest(
      maintenanceParamsSchema,
      rawParams,
      'Invalid activity_id parameter',
    );
    const body = parseMaintenanceRequest(
      completeMaintenanceSchema,
      rawBody,
      'Invalid completion payload',
    );
    try {
      return await this.activities.complete(
        params.activity_id,
        body.outcome,
        body.outcome_note,
        this.humanActor(principal, request),
        idempotencyKeyHeader?.trim() || undefined,
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post(':activity_id/abort')
  @RequirePermissions('maintenance:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Abort Maintenance Activity (`IN_PROGRESS` -> `ABORTED`; never auto-unlocks assets)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ description: 'Maintenance Activity aborted.' })
  @ApiNotFoundResponse({ description: 'Maintenance Activity was not found.' })
  @ApiConflictResponse({
    description: 'Invalid state transition or idempotency conflict.',
  })
  async abort(
    @Param() rawParams: MaintenanceParamsDto,
    @Body() rawBody: ReasonMaintenanceDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseMaintenanceRequest(
      maintenanceParamsSchema,
      rawParams,
      'Invalid activity_id parameter',
    );
    const body = parseMaintenanceRequest(
      reasonMaintenanceSchema,
      rawBody,
      'Invalid abort payload',
    );
    try {
      return await this.activities.abort(
        params.activity_id,
        body.reason,
        this.humanActor(principal, request),
        idempotencyKeyHeader?.trim() || undefined,
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post(':activity_id/cancel')
  @RequirePermissions('maintenance:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Cancel planned Maintenance Activity (`PLANNED` -> `CANCELLED`; never touches assets)',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ description: 'Maintenance Activity cancelled.' })
  @ApiNotFoundResponse({ description: 'Maintenance Activity was not found.' })
  @ApiConflictResponse({
    description: 'Invalid state transition or idempotency conflict.',
  })
  async cancel(
    @Param() rawParams: MaintenanceParamsDto,
    @Body() rawBody: ReasonMaintenanceDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseMaintenanceRequest(
      maintenanceParamsSchema,
      rawParams,
      'Invalid activity_id parameter',
    );
    const body = parseMaintenanceRequest(
      reasonMaintenanceSchema,
      rawBody,
      'Invalid cancel payload',
    );
    try {
      return await this.activities.cancel(
        params.activity_id,
        body.reason,
        this.humanActor(principal, request),
        idempotencyKeyHeader?.trim() || undefined,
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post(':activity_id/qr-verifications')
  @RequirePermissions('maintenance:execute')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Record an optional QR verification scan against a Maintenance Activity (`IN_PROGRESS` only)',
  })
  @ApiOkResponse({ description: 'QR verification recorded.' })
  @ApiNotFoundResponse({ description: 'Maintenance Activity was not found.' })
  @ApiConflictResponse({ description: 'Activity is not IN_PROGRESS.' })
  async verifyQr(
    @Param() rawParams: MaintenanceParamsDto,
    @Body() rawBody: VerifyMaintenanceQrDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseMaintenanceRequest(
      maintenanceParamsSchema,
      rawParams,
      'Invalid activity_id parameter',
    );
    const body = parseMaintenanceRequest(
      verifyMaintenanceQrSchema,
      rawBody,
      'Invalid QR verification payload',
    );
    try {
      return await this.activities.verifyQr(
        params.activity_id,
        body,
        this.humanActor(principal, request),
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  @Post(':activity_id/evidence')
  @RequirePermissions('maintenance:execute')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Attach an evidence reference to a Maintenance Activity or step (`IN_PROGRESS` only)',
  })
  @ApiOkResponse({ description: 'Evidence reference attached.' })
  @ApiNotFoundResponse({
    description: 'Maintenance Activity or step was not found.',
  })
  @ApiConflictResponse({ description: 'Activity is not IN_PROGRESS.' })
  async addEvidence(
    @Param() rawParams: MaintenanceParamsDto,
    @Body() rawBody: AddMaintenanceEvidenceDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseMaintenanceRequest(
      maintenanceParamsSchema,
      rawParams,
      'Invalid activity_id parameter',
    );
    const body = parseMaintenanceRequest(
      addMaintenanceEvidenceSchema,
      rawBody,
      'Invalid evidence reference payload',
    );
    try {
      return await this.activities.addEvidence(
        params.activity_id,
        body,
        this.humanActor(principal, request),
      );
    } catch (error) {
      throw mapDomainError(error);
    }
  }

  private humanActor(
    principal: AuthenticatedHumanContext,
    request: RequestWithCorrelation,
  ): MaintenanceActor {
    const requestId =
      request.requestId ??
      (typeof request.id === 'string' ? request.id : undefined);
    return {
      type: 'user',
      id: principal.userId,
      role: principal.role,
      context: requestId ? { request_id: requestId } : undefined,
    };
  }
}

function mapDomainError(error: unknown): unknown {
  if (
    error instanceof MaintenanceNotFoundError ||
    error instanceof MaintenanceStepNotFoundError ||
    error instanceof MaintenanceTicketNotFoundError
  ) {
    return new NotFoundException({ message: error.message });
  }
  if (error instanceof MaintenanceTicketAccessDeniedError) {
    return new ForbiddenException({ message: error.message });
  }
  if (
    error instanceof MaintenanceStateConflictError ||
    error instanceof MaintenanceIdempotencyConflictError
  ) {
    return new ConflictException({ message: error.message });
  }
  if (error instanceof MaintenanceValidationError) {
    return new BadRequestException({ message: error.message });
  }
  return error;
}

function encodeCursor(activityId: string): string {
  return Buffer.from(
    JSON.stringify({ activity_id: activityId }),
    'utf8',
  ).toString('base64url');
}

function decodeCursor(cursor: string): string {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      Object.keys(parsed).length !== 1 ||
      !('activity_id' in parsed) ||
      typeof parsed.activity_id !== 'string' ||
      parsed.activity_id.trim().length === 0
    ) {
      throw new Error('invalid cursor');
    }
    return parsed.activity_id;
  } catch {
    throw new BadRequestException('Maintenance Activity cursor is invalid');
  }
}

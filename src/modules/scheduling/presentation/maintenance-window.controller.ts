import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  CurrentHumanPrincipal,
  RequirePermissions,
  type AuthenticatedHumanContext,
} from '@modules/iam';
import { ApiSchemaVersion, createPaginatedResult } from '@platform/http';
import { MaintenanceWindowUseCases } from '../application/maintenance-window.use-cases';
import {
  decodeCursor,
  encodeCursor,
  mapSchedulingDomainError,
} from './scheduling-error.mapper';
import {
  CreateWindowDto,
  ExtendWindowDto,
  ListWindowsQueryDto,
  PreviewWindowDto,
  ReasonDto,
  WindowParamsDto,
  createWindowSchema,
  extendWindowSchema,
  listWindowsQuerySchema,
  parseSchedulingRequest,
  previewWindowSchema,
  reasonSchema,
  windowParamsSchema,
} from './scheduling.schemas';

interface RequestWithCorrelation {
  readonly id?: string;
  readonly requestId?: string;
}

@ApiTags('Scheduling Maintenance Windows')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@ApiSchemaVersion('1.0')
@Controller('scheduling/windows')
export class MaintenanceWindowController {
  constructor(private readonly windows: MaintenanceWindowUseCases) {}

  @Get()
  @RequirePermissions('scheduling:read')
  @ApiOperation({ summary: 'List Scheduled Maintenance Windows' })
  @ApiOkResponse({ description: 'Cursor-paginated Maintenance Windows.' })
  async list(@Query() rawQuery: ListWindowsQueryDto) {
    const query = parseSchedulingRequest(listWindowsQuerySchema, rawQuery);
    const page = await this.windows.list({
      afterWindowId: query.cursor ? decodeCursor(query.cursor) : undefined,
      pageSize: query.page_size,
      siteId: query.site_id,
      roomId: query.room_id,
      rackId: query.rack_id,
      assetId: query.asset_id,
      status: query.status,
      fromUtc: query.from_utc ? new Date(query.from_utc) : undefined,
      toUtc: query.to_utc ? new Date(query.to_utc) : undefined,
    });
    return createPaginatedResult(page.items, {
      type: 'cursor',
      next_cursor: page.nextCursor ? encodeCursor(page.nextCursor) : null,
    });
  }

  @Get(':window_id')
  @RequirePermissions('scheduling:read')
  @ApiOperation({ summary: 'Get a single Maintenance Window' })
  @ApiOkResponse({ description: 'Maintenance Window detail.' })
  async getById(@Param() rawParams: WindowParamsDto) {
    const params = parseSchedulingRequest(windowParamsSchema, rawParams);
    try {
      return await this.windows.getById(params.window_id);
    } catch (error) {
      throw mapSchedulingDomainError(error);
    }
  }

  @Post('preview')
  @RequirePermissions('scheduling:read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Dry-run guardrail and N+1 redundancy conflict evaluation',
  })
  @ApiOkResponse({ description: 'Guardrail evaluation result.' })
  async preview(@Body() rawBody: PreviewWindowDto) {
    const body = parseSchedulingRequest(previewWindowSchema, rawBody);
    try {
      return await this.windows.preview(body);
    } catch (error) {
      throw mapSchedulingDomainError(error);
    }
  }

  @Post()
  @RequirePermissions('scheduling:manage')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a Scheduled Maintenance Window' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiCreatedResponse({ description: 'Maintenance Window created.' })
  async create(
    @Body() rawBody: CreateWindowDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const body = parseSchedulingRequest(createWindowSchema, rawBody);
    try {
      return await this.windows.create(
        body,
        {
          type: 'user',
          id: principal.userId,
          permissions: principal.effectivePermissions,
          context: { request_id: request.requestId ?? request.id },
        },
        idempotencyKey?.trim() || undefined,
      );
    } catch (error) {
      throw mapSchedulingDomainError(error);
    }
  }

  @Post(':window_id/extend')
  @RequirePermissions('scheduling:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Extend Maintenance Window ends_at_utc' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ description: 'Maintenance Window extended.' })
  async extend(
    @Param() rawParams: WindowParamsDto,
    @Body() rawBody: ExtendWindowDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseSchedulingRequest(windowParamsSchema, rawParams);
    const body = parseSchedulingRequest(extendWindowSchema, rawBody);
    try {
      return await this.windows.extend(
        params.window_id,
        body,
        {
          type: 'user',
          id: principal.userId,
          permissions: principal.effectivePermissions,
          context: { request_id: request.requestId ?? request.id },
        },
        idempotencyKey?.trim() || undefined,
      );
    } catch (error) {
      throw mapSchedulingDomainError(error);
    }
  }

  @Post(':window_id/end-early')
  @RequirePermissions('scheduling:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'End an ACTIVE Maintenance Window early and reconcile alerts',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ description: 'Maintenance Window ended early.' })
  async endEarly(
    @Param() rawParams: WindowParamsDto,
    @Body() rawBody: ReasonDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseSchedulingRequest(windowParamsSchema, rawParams);
    const body = parseSchedulingRequest(reasonSchema, rawBody);
    try {
      return await this.windows.endEarly(
        params.window_id,
        body.reason,
        {
          type: 'user',
          id: principal.userId,
          permissions: principal.effectivePermissions,
          context: { request_id: request.requestId ?? request.id },
        },
        idempotencyKey?.trim() || undefined,
      );
    } catch (error) {
      throw mapSchedulingDomainError(error);
    }
  }

  @Post(':window_id/cancel')
  @RequirePermissions('scheduling:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel a Maintenance Window' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ description: 'Maintenance Window cancelled.' })
  async cancel(
    @Param() rawParams: WindowParamsDto,
    @Body() rawBody: ReasonDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseSchedulingRequest(windowParamsSchema, rawParams);
    const body = parseSchedulingRequest(reasonSchema, rawBody);
    try {
      return await this.windows.cancel(
        params.window_id,
        body.reason,
        {
          type: 'user',
          id: principal.userId,
          permissions: principal.effectivePermissions,
          context: { request_id: request.requestId ?? request.id },
        },
        idempotencyKey?.trim() || undefined,
      );
    } catch (error) {
      throw mapSchedulingDomainError(error);
    }
  }
}

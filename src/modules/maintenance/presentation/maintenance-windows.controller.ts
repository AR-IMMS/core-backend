import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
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
import { ZodError } from 'zod';
import { MaintenanceWindowUseCases } from '../application/maintenance-window.use-cases';
import {
  deriveMaintenanceWindowStatus,
  type MaintenanceWindowRecord,
} from '../domain/maintenance-window';
import {
  CancelMaintenanceWindowDto,
  cancelMaintenanceWindowSchema,
  CreateMaintenanceWindowDto,
  createMaintenanceWindowSchema,
  ListMaintenanceWindowsQueryDto,
  listMaintenanceWindowsQuerySchema,
  MaintenanceWindowParamsDto,
  maintenanceWindowParamsSchema,
  UpdateMaintenanceWindowDto,
  updateMaintenanceWindowSchema,
} from './maintenance-windows.schemas';

@ApiTags('Maintenance Windows')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@Controller('maintenance-windows')
export class MaintenanceWindowsController {
  constructor(private readonly useCases: MaintenanceWindowUseCases) {}

  @Get()
  @RequirePermissions('maintenance:read')
  @ApiOperation({ summary: 'List scheduled maintenance windows' })
  @ApiOkResponse({ description: 'List of scheduled maintenance windows.' })
  async list(@Query() rawQuery: ListMaintenanceWindowsQueryDto) {
    const query = parseOrThrow(listMaintenanceWindowsQuerySchema, rawQuery);
    const records = await this.useCases.list({
      status: query.status,
      scopeType: query.scope_type,
      scopeId: query.scope_id,
      activeAt: query.active_at ? new Date(query.active_at) : undefined,
    });
    const now = new Date();
    return records.map((record) => serializeWindow(record, now));
  }

  @Get(':window_id')
  @RequirePermissions('maintenance:read')
  @ApiOperation({ summary: 'Get a scheduled maintenance window' })
  @ApiOkResponse({ description: 'Maintenance window details.' })
  async get(@Param() rawParams: MaintenanceWindowParamsDto) {
    const params = parseOrThrow(maintenanceWindowParamsSchema, rawParams);
    const record = await this.useCases.getById(params.window_id);
    return serializeWindow(record, new Date());
  }

  @Post()
  @RequirePermissions('maintenance:manage')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a time-bounded scheduled maintenance window',
  })
  @ApiCreatedResponse({ description: 'Maintenance window created.' })
  async create(
    @Body() rawBody: CreateMaintenanceWindowDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
  ) {
    const body = parseOrThrow(createMaintenanceWindowSchema, rawBody);
    const record = await this.useCases.create({
      title: body.title,
      reason: body.reason,
      scopeType: body.scope_type,
      scopeId: body.scope_id,
      startsAt: new Date(body.starts_at),
      endsAt: new Date(body.ends_at),
      actorId: principal.userId,
    });
    return serializeWindow(record, new Date());
  }

  @Patch(':window_id')
  @RequirePermissions('maintenance:manage')
  @ApiOperation({ summary: 'Update a scheduled or active maintenance window' })
  @ApiOkResponse({ description: 'Maintenance window updated.' })
  async update(
    @Param() rawParams: MaintenanceWindowParamsDto,
    @Body() rawBody: UpdateMaintenanceWindowDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
  ) {
    const params = parseOrThrow(maintenanceWindowParamsSchema, rawParams);
    const body = parseOrThrow(updateMaintenanceWindowSchema, rawBody);
    const record = await this.useCases.update({
      windowId: params.window_id,
      title: body.title,
      reason: body.reason,
      startsAt: body.starts_at ? new Date(body.starts_at) : undefined,
      endsAt: body.ends_at ? new Date(body.ends_at) : undefined,
      actorId: principal.userId,
    });
    return serializeWindow(record, new Date());
  }

  @Post(':window_id/cancel')
  @RequirePermissions('maintenance:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel a scheduled or active maintenance window' })
  @ApiOkResponse({ description: 'Maintenance window cancelled.' })
  async cancel(
    @Param() rawParams: MaintenanceWindowParamsDto,
    @Body() rawBody: CancelMaintenanceWindowDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
  ) {
    const params = parseOrThrow(maintenanceWindowParamsSchema, rawParams);
    const body = parseOrThrow(cancelMaintenanceWindowSchema, rawBody);
    const record = await this.useCases.cancel({
      windowId: params.window_id,
      reason: body.reason,
      actorId: principal.userId,
    });
    return serializeWindow(record, new Date());
  }
}

function serializeWindow(record: MaintenanceWindowRecord, now: Date) {
  return {
    window_id: record.windowId,
    title: record.title,
    reason: record.reason,
    scope_type: record.scopeType,
    scope_id: record.scopeId,
    starts_at: record.startsAt.toISOString(),
    ends_at: record.endsAt.toISOString(),
    status: deriveMaintenanceWindowStatus(record, now),
    cancelled_at: record.cancelledAt ? record.cancelledAt.toISOString() : null,
    cancelled_by: record.cancelledBy,
    cancel_reason: record.cancelReason,
    created_by: record.createdBy,
    created_at: record.createdAt.toISOString(),
    updated_at: record.updatedAt.toISOString(),
  };
}

function parseOrThrow<T>(
  schema: { parse(input: unknown): T },
  raw: unknown,
): T {
  try {
    return schema.parse(raw);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new BadRequestException({
        message: 'Invalid maintenance window request',
      });
    }
    throw error;
  }
}

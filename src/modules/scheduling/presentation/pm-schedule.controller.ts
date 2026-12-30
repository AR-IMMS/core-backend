import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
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
import { PmScheduleUseCases } from '../application/pm-schedule.use-cases';
import {
  decodeCursor,
  encodeCursor,
  mapSchedulingDomainError,
} from './scheduling-error.mapper';
import {
  CreatePmScheduleDto,
  ListPmOccurrencesQueryDto,
  ListPmSchedulesQueryDto,
  ScheduleParamsDto,
  UpdatePmScheduleDto,
  createPmScheduleSchema,
  listPmOccurrencesQuerySchema,
  listPmSchedulesQuerySchema,
  parseSchedulingRequest,
  scheduleParamsSchema,
  updatePmScheduleSchema,
} from './scheduling.schemas';

interface RequestWithCorrelation {
  readonly id?: string;
  readonly requestId?: string;
}

@ApiTags('Scheduling PM Schedules')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@ApiSchemaVersion('1.0')
@Controller('scheduling/pm-schedules')
export class PmScheduleController {
  constructor(private readonly schedules: PmScheduleUseCases) {}

  @Get()
  @RequirePermissions('scheduling:read')
  @ApiOperation({ summary: 'List Recurring PM Schedules' })
  @ApiOkResponse({ description: 'Cursor-paginated PM Schedules.' })
  async list(@Query() rawQuery: ListPmSchedulesQueryDto) {
    const query = parseSchedulingRequest(listPmSchedulesQuerySchema, rawQuery);
    const page = await this.schedules.list({
      afterScheduleId: query.cursor ? decodeCursor(query.cursor) : undefined,
      pageSize: query.page_size,
      status: query.status,
    });
    return createPaginatedResult(page.items, {
      type: 'cursor',
      next_cursor: page.nextCursor ? encodeCursor(page.nextCursor) : null,
    });
  }

  @Get(':schedule_id')
  @RequirePermissions('scheduling:read')
  @ApiOperation({ summary: 'Get a single PM Schedule' })
  @ApiOkResponse({ description: 'PM Schedule detail.' })
  async getById(@Param() rawParams: ScheduleParamsDto) {
    const params = parseSchedulingRequest(scheduleParamsSchema, rawParams);
    try {
      return await this.schedules.getById(params.schedule_id);
    } catch (error) {
      throw mapSchedulingDomainError(error);
    }
  }

  @Post()
  @RequirePermissions('scheduling:manage')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a Recurring PM Schedule' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiCreatedResponse({ description: 'PM Schedule created.' })
  async create(
    @Body() rawBody: CreatePmScheduleDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const body = parseSchedulingRequest(createPmScheduleSchema, rawBody);
    try {
      return await this.schedules.create(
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

  @Patch(':schedule_id')
  @RequirePermissions('scheduling:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update or pause/resume/archive a PM Schedule' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ description: 'PM Schedule updated.' })
  async update(
    @Param() rawParams: ScheduleParamsDto,
    @Body() rawBody: UpdatePmScheduleDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseSchedulingRequest(scheduleParamsSchema, rawParams);
    const body = parseSchedulingRequest(updatePmScheduleSchema, rawBody);
    try {
      return await this.schedules.update(
        params.schedule_id,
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

  @Get(':schedule_id/occurrences')
  @RequirePermissions('scheduling:read')
  @ApiOperation({ summary: 'List occurrences of a PM Schedule' })
  @ApiOkResponse({ description: 'Cursor-paginated PM Occurrences.' })
  async listOccurrences(
    @Param() rawParams: ScheduleParamsDto,
    @Query() rawQuery: ListPmOccurrencesQueryDto,
  ) {
    const params = parseSchedulingRequest(scheduleParamsSchema, rawParams);
    const query = parseSchedulingRequest(
      listPmOccurrencesQuerySchema,
      rawQuery,
    );
    try {
      const page = await this.schedules.listOccurrences({
        scheduleId: params.schedule_id,
        afterOccurrenceId: query.cursor
          ? decodeCursor(query.cursor)
          : undefined,
        pageSize: query.page_size,
        status: query.status,
      });
      return createPaginatedResult(page.items, {
        type: 'cursor',
        next_cursor: page.nextCursor ? encodeCursor(page.nextCursor) : null,
      });
    } catch (error) {
      throw mapSchedulingDomainError(error);
    }
  }
}

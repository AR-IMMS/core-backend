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
import { ChangeFreezeUseCases } from '../application/change-freeze.use-cases';
import {
  decodeCursor,
  encodeCursor,
  mapSchedulingDomainError,
} from './scheduling-error.mapper';
import {
  CreateChangeFreezeDto,
  FreezeParamsDto,
  ListChangeFreezesQueryDto,
  ReasonDto,
  createChangeFreezeSchema,
  freezeParamsSchema,
  listChangeFreezesQuerySchema,
  parseSchedulingRequest,
  reasonSchema,
} from './scheduling.schemas';

interface RequestWithCorrelation {
  readonly id?: string;
  readonly requestId?: string;
}

@ApiTags('Scheduling Change Freezes')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@ApiSchemaVersion('1.0')
@Controller('scheduling/change-freezes')
export class ChangeFreezeController {
  constructor(private readonly freezes: ChangeFreezeUseCases) {}

  @Get()
  @RequirePermissions('scheduling:read')
  @ApiOperation({ summary: 'List Change Freezes' })
  @ApiOkResponse({ description: 'Cursor-paginated list of Change Freezes.' })
  async list(@Query() rawQuery: ListChangeFreezesQueryDto) {
    const query = parseSchedulingRequest(
      listChangeFreezesQuerySchema,
      rawQuery,
    );
    const page = await this.freezes.list({
      afterFreezeId: query.cursor ? decodeCursor(query.cursor) : undefined,
      pageSize: query.page_size,
      status: query.status,
      fromUtc: query.from_utc ? new Date(query.from_utc) : undefined,
      toUtc: query.to_utc ? new Date(query.to_utc) : undefined,
    });
    return createPaginatedResult(page.items, {
      type: 'cursor',
      next_cursor: page.nextCursor ? encodeCursor(page.nextCursor) : null,
    });
  }

  @Get(':freeze_id')
  @RequirePermissions('scheduling:read')
  @ApiOperation({ summary: 'Get a single Change Freeze' })
  @ApiOkResponse({ description: 'Change Freeze detail.' })
  async getById(@Param() rawParams: FreezeParamsDto) {
    const params = parseSchedulingRequest(freezeParamsSchema, rawParams);
    try {
      return await this.freezes.getById(params.freeze_id);
    } catch (error) {
      throw mapSchedulingDomainError(error);
    }
  }

  @Post()
  @RequirePermissions('scheduling:manage')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a Change Freeze window' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiCreatedResponse({ description: 'Change Freeze created.' })
  async create(
    @Body() rawBody: CreateChangeFreezeDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const body = parseSchedulingRequest(createChangeFreezeSchema, rawBody);
    try {
      return await this.freezes.create(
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

  @Post(':freeze_id/cancel')
  @RequirePermissions('scheduling:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel an active Change Freeze' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ description: 'Change Freeze cancelled.' })
  async cancel(
    @Param() rawParams: FreezeParamsDto,
    @Body() rawBody: ReasonDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseSchedulingRequest(freezeParamsSchema, rawParams);
    const body = parseSchedulingRequest(reasonSchema, rawBody);
    try {
      return await this.freezes.cancel(
        params.freeze_id,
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

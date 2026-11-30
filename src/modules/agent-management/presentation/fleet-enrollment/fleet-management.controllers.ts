import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Req,
  Res,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags, ApiOperation } from '@nestjs/swagger';
import type { Response } from 'express';
import { PaginatedResult } from '@platform/http/api/pagination/paginated-result';
import {
  CurrentHumanPrincipal,
  RequirePermissions,
  type AuthenticatedHumanContext,
} from '@modules/iam/presentation/authorization.decorators';
import { getRequestId } from '@platform/http/request-context/request-id';
import {
  FleetInstallationQueries,
  FleetBindingQueries,
} from '../../application/queries/fleet-queries';
import {
  RequestAgentUnlinkUseCase,
  GetFleetOperationUseCase,
  operationView,
} from '../../application/operations/fleet-operation.use-cases';
import {
  BindingListDto,
  BindingParamsDto,
  InstallationListDto,
  InstallationParamsDto,
  OperationParamsDto,
} from './fleet-query.dto';
import { fleetResponse } from './fleet-api-errors';

function actor(
  principal: AuthenticatedHumanContext,
  request: { id?: unknown },
) {
  return { actorId: principal.userId, requestId: getRequestId(request) };
}

@ApiTags('Fleet Installations')
@ApiBearerAuth('HumanAccessToken')
@Controller('fleet/installations')
export class FleetInstallationController {
  constructor(private readonly queries: FleetInstallationQueries) {}
  @Get()
  @RequirePermissions('agent:manage')
  @ApiOperation({ summary: 'List canonical Fleet installations' })
  list(
    @Query() query: InstallationListDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(async () => {
      const page = await this.queries.list(
        {
          cursor: query.cursor,
          limit: query.limit,
          nodeId: query.node_id,
          status: query.status,
        },
        actor(principal, request),
      );
      return new PaginatedResult([...page.items], {
        type: 'cursor',
        next_cursor: page.nextCursor,
      });
    });
  }
  @Get(':installationId')
  @RequirePermissions('agent:manage')
  @ApiOperation({ summary: 'Read an installation with Core asset context' })
  get(
    @Param() params: InstallationParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() =>
      this.queries.get(params.installationId, actor(principal, request)),
    );
  }
}

@ApiTags('Fleet Bindings')
@ApiBearerAuth('HumanAccessToken')
@Controller('fleet/bindings')
export class FleetBindingController {
  constructor(
    private readonly queries: FleetBindingQueries,
    private readonly unlinkUseCase: RequestAgentUnlinkUseCase,
  ) {}
  @Get()
  @RequirePermissions('agent:manage')
  @ApiOperation({ summary: 'List active and historical business bindings' })
  list(@Query() query: BindingListDto) {
    return fleetResponse(async () => {
      const page = await this.queries.list({
        cursor: query.cursor,
        limit: query.limit,
        nodeId: query.node_id,
        installationId: query.installation_id,
        status: query.status,
      });
      return new PaginatedResult([...page.items], {
        type: 'cursor',
        next_cursor: page.nextCursor,
      });
    });
  }
  @Get(':bindingId')
  @RequirePermissions('agent:manage')
  @ApiOperation({ summary: 'Read an exact business binding' })
  get(@Param() params: BindingParamsDto) {
    return fleetResponse(() => this.queries.get(params.bindingId));
  }
  @Post(':bindingId/unlink')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermissions('agent:manage')
  @ApiOperation({ summary: 'Submit an idempotent Agent unlink operation' })
  unlink(
    @Param() params: BindingParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
    @Res({ passthrough: true }) response: Response,
  ) {
    return fleetResponse(async () => {
      const result = await this.unlinkUseCase.execute(
        params.bindingId,
        actor(principal, request),
      );
      response.setHeader(
        'Location',
        `/api/v1/fleet/operations/${result.operationId}`,
      );
      return {
        operation_id: result.operationId,
        binding_id: result.bindingId,
        status: result.status,
      };
    });
  }
}

@ApiTags('Fleet Operations')
@ApiBearerAuth('HumanAccessToken')
@Controller('fleet/operations')
export class FleetOperationController {
  constructor(private readonly query: GetFleetOperationUseCase) {}
  @Get(':operationId')
  @RequirePermissions('agent:manage')
  @ApiOperation({ summary: 'Read the retained unlink operation status' })
  get(@Param() params: OperationParamsDto) {
    return fleetResponse(async () =>
      operationView(await this.query.execute(params.operationId)),
    );
  }
}

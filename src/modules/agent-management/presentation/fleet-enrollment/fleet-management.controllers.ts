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
} from '@modules/iam';
import { getRequestId } from '@platform/http/request-context/request-id';
import {
  FleetInstallationQueries,
  FleetBindingQueries,
} from '../../application/queries/fleet-queries';
import { GetFleetInventorySummaryUseCase } from '../../application/queries/fleet-inventory-summary.query';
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
  return {
    actorId: principal.userId,
    actorRole: principal.role,
    requestId: getRequestId(request),
  };
}

@ApiTags('Fleet Agents')
@ApiBearerAuth('HumanAccessToken')
@Controller('fleet/agents')
export class FleetInstallationController {
  constructor(
    private readonly queries: FleetInstallationQueries,
    private readonly summaryQuery: GetFleetInventorySummaryUseCase,
  ) {}
  @Get()
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'List canonical Fleet Agents' })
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
          status: query.trust_status,
        },
        actor(principal, request),
      );
      return new PaginatedResult([...page.items], {
        type: 'cursor',
        next_cursor: page.nextCursor,
      });
    });
  }
  @Get('summary')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'Get Fleet-managed Agent inventory summary' })
  summary(
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() =>
      this.summaryQuery.execute(actor(principal, request)),
    );
  }
  @Get(':agentId')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'Read an Agent with Core asset context' })
  get(
    @Param() params: InstallationParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() =>
      this.queries.get(params.agentId, actor(principal, request)),
    );
  }
}

@ApiTags('Fleet Asset Associations')
@ApiBearerAuth('HumanAccessToken')
@Controller('fleet/asset-associations')
export class FleetBindingController {
  constructor(
    private readonly queries: FleetBindingQueries,
    private readonly unlinkUseCase: RequestAgentUnlinkUseCase,
  ) {}
  @Get()
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'List active and historical asset associations' })
  list(@Query() query: BindingListDto) {
    return fleetResponse(async () => {
      const page = await this.queries.list({
        cursor: query.cursor,
        limit: query.limit,
        nodeId: query.node_id,
        installationId: query.agent_id,
        status:
          query.association_status === 'ACTIVE'
            ? 'active'
            : query.association_status === 'REVOKED'
              ? 'revoked'
              : undefined,
      });
      return new PaginatedResult([...page.items], {
        type: 'cursor',
        next_cursor: page.nextCursor,
      });
    });
  }
  @Get(':associationId')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'Read an exact asset association' })
  get(@Param() params: BindingParamsDto) {
    return fleetResponse(() => this.queries.get(params.associationId));
  }
  @Post(':associationId/unlink')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermissions('fleet:ops:execute')
  @ApiOperation({ summary: 'Submit an idempotent Agent unlink operation' })
  unlink(
    @Param() params: BindingParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
    @Res({ passthrough: true }) response: Response,
  ) {
    return fleetResponse(async () => {
      const result = await this.unlinkUseCase.execute(
        params.associationId,
        actor(principal, request),
      );
      response.setHeader(
        'Location',
        `/api/v1/fleet/operations/${result.operationId}`,
      );
      return {
        operation_id: result.operationId,
        asset_association_id: result.bindingId,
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
  @RequirePermissions('fleet:read')
  @ApiOperation({
    summary: 'Read an unlink or collector restart operation status',
  })
  get(
    @Param() params: OperationParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(async () =>
      operationView(
        await this.query.execute(params.operationId, actor(principal, request)),
      ),
    );
  }
}

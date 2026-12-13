import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Req,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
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
import { UnlinkAgentBindingUseCase } from '../../application/unlink/unlink-agent-binding.use-case';
import {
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
    private readonly unlinkUseCase: UnlinkAgentBindingUseCase,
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
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions('fleet:ops:execute')
  @ApiOperation({ summary: 'Revoke an active Agent asset association' })
  @ApiNoContentResponse({ description: 'Agent unlinked.' })
  async unlink(
    @Param() params: BindingParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ): Promise<void> {
    await fleetResponse(() =>
      this.unlinkUseCase.executeByBindingId(
        params.associationId,
        actor(principal, request),
      ),
    );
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
    summary: 'Read a collector restart operation status',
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

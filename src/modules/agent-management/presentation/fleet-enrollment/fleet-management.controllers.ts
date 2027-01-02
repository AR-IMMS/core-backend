import {
  Controller,
  Get,
  Header,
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
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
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
import { FleetOperationsService } from '../../application/fleet/fleet-operations.service';
import { operationView } from '../../application/operations/fleet-operation.use-cases';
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
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'List canonical Fleet Agents' })
  @ApiOkResponse({ description: 'Cursor-paginated Fleet Agents.' })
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
          search: query.search,
          connectivity: query.connectivity,
          configState: query.config_state,
          os: query.os,
          env: query.env,
          managedBy: query.managed_by,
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
  @Header('Cache-Control', 'no-store')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'Get Fleet-managed Agent inventory summary' })
  @ApiOkResponse({ description: 'Fleet-managed Agent inventory summary.' })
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
  @ApiParam({ name: 'agentId', required: true, type: String })
  @ApiOkResponse({ description: 'Fleet Agent with Core asset context.' })
  @ApiNotFoundResponse({ description: 'Agent was not found.' })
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
  @ApiOkResponse({ description: 'Cursor-paginated Asset Associations.' })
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
  @ApiParam({ name: 'associationId', required: true, type: String })
  @ApiOkResponse({ description: 'Asset Association details.' })
  @ApiNotFoundResponse({ description: 'Asset Association was not found.' })
  get(@Param() params: BindingParamsDto) {
    return fleetResponse(() => this.queries.get(params.associationId));
  }
  @Post(':associationId/unlink')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions('fleet:rollout:execute')
  @ApiOperation({ summary: 'Revoke an active Agent asset association' })
  @ApiParam({ name: 'associationId', required: true, type: String })
  @ApiNoContentResponse({ description: 'Agent unlinked.' })
  @ApiNotFoundResponse({ description: 'Asset Association was not found.' })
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
  constructor(private readonly operations: FleetOperationsService) {}
  @Get(':operationId')
  @RequirePermissions('fleet:read')
  @ApiOperation({
    summary: 'Read a collector restart operation status',
  })
  @ApiParam({ name: 'operationId', required: true, type: String })
  @ApiOkResponse({
    description: 'Collector restart operation status (COLLECTOR_RESTART).',
  })
  @ApiNotFoundResponse({ description: 'Operation was not found.' })
  get(
    @Param() params: OperationParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(async () =>
      operationView(
        await this.operations.getRestartOperation(
          params.operationId,
          actor(principal, request),
        ),
      ),
    );
  }
}

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentHumanPrincipal,
  RequirePermissions,
  type AuthenticatedHumanContext,
} from '@modules/iam';
import { FleetRuntimeService } from '../../application/fleet/fleet-runtime.service';
import { fleetResponse } from '../fleet-enrollment/fleet-api-errors';
import {
  AgentIdParamsDto,
  CheckCompatibilityBodyDto,
} from './fleet-management.dto';
import { buildFleetActor } from './idempotency-key.util';

@ApiTags('Fleet Agent Runtime')
@ApiBearerAuth('HumanAccessToken')
@Controller('fleet/agents')
export class FleetRuntimeController {
  constructor(private readonly runtime: FleetRuntimeService) {}

  @Get(':agentId/runtime')
  @RequirePermissions('fleet:read')
  @ApiOperation({
    summary: 'Read live Agent capabilities and AvailableComponents',
  })
  @ApiParam({ name: 'agentId', required: true, type: String })
  @ApiOkResponse({
    description: 'Live Agent runtime capabilities and available components.',
  })
  getRuntime(
    @Param() params: AgentIdParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() =>
      this.runtime.getAgentRuntime(
        params.agentId,
        buildFleetActor(principal, request),
      ),
    );
  }

  @Post(':agentId/compatibility-check')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('fleet:read')
  @ApiOperation({
    summary: 'Check live Agent compatibility against a Revision or components',
  })
  @ApiParam({ name: 'agentId', required: true, type: String })
  @ApiOkResponse({ description: 'Compatibility check result.' })
  checkCompatibility(
    @Param() params: AgentIdParamsDto,
    @Body() body: CheckCompatibilityBodyDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() =>
      this.runtime.checkCompatibility(
        {
          agentId: params.agentId,
          revisionId: body.revision_id,
          requiredComponents: body.required_components,
        },
        buildFleetActor(principal, request),
      ),
    );
  }
}

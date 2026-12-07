import {
  Body,
  Get,
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Controller,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  Headers,
} from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentHumanPrincipal, RequirePermissions } from '@modules/iam';
import type { AuthenticatedHumanContext } from '@modules/iam';
import { getRequestId } from '@platform/http/request-context/request-id';
import {
  FleetConflictError,
  FleetProtocolError,
  FleetUnavailableError,
} from '../../application/ports/fleet/fleet-errors';
import { FleetOperationPendingError } from '../../application/enrollment/errors/fleet-operation-pending.error';
import { GetFleetInvitationUseCase } from '../../application/queries/fleet-queries';
import { InvitationParamsDto } from './fleet-query.dto';
import { fleetResponse } from './fleet-api-errors';
import { RequestFleetInvitationUseCase } from '../../application/enrollment/request-fleet-invitation.use-case';
import {
  AgentNodeNotEligibleError,
  AgentNodeNotFoundError,
} from '../../application/enrollment/errors/node-eligibility.errors';

const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const nodeParamsSchema = z
  .object({
    node_id: z.uuid(),
    target_agent_id: z
      .string()
      .regex(
        CANONICAL_UUID,
        'target_agent_id must be a canonical lowercase UUID',
      )
      .optional(),
  })
  .strict();
export class NodeParamsDto extends createZodDto(nodeParamsSchema) {}

@ApiTags('Fleet Enrollment')
@ApiBearerAuth('HumanAccessToken')
@Controller('fleet/invitations')
export class FleetInvitationController {
  constructor(
    private readonly requestInvitation: RequestFleetInvitationUseCase,
    private readonly getInvitation: GetFleetInvitationUseCase,
  ) {}

  @Get(':invitationId')
  @RequirePermissions('agent:manage')
  @ApiOperation({
    summary: 'Read enrollment progress without mutating the binding',
  })
  @ApiParam({ name: 'invitationId' })
  getById(
    @Param() params: InvitationParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() =>
      this.getInvitation.execute(params.invitationId, {
        actorId: principal.userId,
        requestId: getRequestId(request),
      }),
    );
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('agent:manage')
  @ApiOperation({ summary: 'Request a Fleet enrollment invitation for a Node' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Unique key for this request. Reuse it only when retrying the same request.',
    schema: {
      type: 'string',
      minLength: 16,
      maxLength: 128,
      pattern: '^[A-Za-z0-9._:-]+$',
    },
  })
  @ApiCreatedResponse({ description: 'Fleet invitation operation accepted.' })
  @ApiNotFoundResponse({ description: 'Node does not exist.' })
  async create(
    @Body() params: NodeParamsDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    response.setHeader('Cache-Control', 'no-store');
    if (!isIdempotencyKey(idempotencyKey)) {
      throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
    }
    try {
      const result = await this.requestInvitation.execute({
        nodeId: params.node_id,
        ...(params.target_agent_id !== undefined
          ? { targetAgentId: params.target_agent_id }
          : {}),
        idempotencyKey,
        actor: { actorId: principal.userId, requestId: getRequestId(request) },
      });
      return {
        operation_id: result.operationId,
        ...(result.invitationId ? { invitation_id: result.invitationId } : {}),
        ...(result.nodeId ? { node_id: result.nodeId } : {}),
        status: result.status,
        ...(result.expiresAt
          ? { expires_at: result.expiresAt.toISOString() }
          : {}),
        ...(result.invitationToken
          ? { invitation_token: result.invitationToken }
          : {}),
        ...(result.installationId
          ? { installation_id: result.installationId }
          : {}),
      };
    } catch (error) {
      if (error instanceof AgentNodeNotFoundError)
        throw new NotFoundException();
      if (error instanceof AgentNodeNotEligibleError) {
        throw new ConflictException({ code: 'NODE_NOT_ELIGIBLE' });
      }
      if (error instanceof FleetConflictError) {
        throw new ConflictException({ code: error.code });
      }
      if (error instanceof FleetOperationPendingError) {
        throw new ServiceUnavailableException({
          code: 'FLEET_OPERATION_PENDING',
          operation_id: error.operationId,
          stage: error.stage,
        });
      }
      if (error instanceof FleetUnavailableError) {
        throw new ServiceUnavailableException({ code: 'FLEET_UNAVAILABLE' });
      }
      if (error instanceof FleetProtocolError) {
        throw new BadGatewayException({ code: 'FLEET_INVALID_RESPONSE' });
      }
      throw error;
    }
  }
}

function isIdempotencyKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 16 &&
    value.length <= 128 &&
    /^[A-Za-z0-9._:-]+$/.test(value)
  );
}

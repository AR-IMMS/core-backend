import {
  Body,
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  Headers,
} from '@nestjs/common';
import type { ServerResponse } from 'node:http';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentHumanPrincipal, RequirePermissions } from '@modules/iam';
import type { AuthenticatedHumanContext } from '@modules/iam';
import { getRequestId } from '@platform/http/request-context/request-id';
import { PaginatedResult } from '@platform/http/api/pagination/paginated-result';
import {
  FleetConflictError,
  FleetProtocolError,
  FleetUnavailableError,
} from '../../application/ports/fleet/fleet-errors';
import { CancelFleetInvitationUseCase } from '../../application/enrollment/cancel-fleet-invitation.use-case';
import { RequestFleetInvitationUseCase } from '../../application/enrollment/request-fleet-invitation.use-case';
import { FleetInvitationQueries } from '../../application/queries/fleet-queries';
import {
  AgentNodeNotEligibleError,
  AgentNodeNotFoundError,
} from '../../application/enrollment/errors/node-eligibility.errors';
import { InvitationListDto, InvitationParamsDto } from './fleet-query.dto';
import { fleetResponse } from './fleet-api-errors';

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
    private readonly cancelInvitation: CancelFleetInvitationUseCase,
    private readonly queries: FleetInvitationQueries,
  ) {}

  @Get()
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'List Fleet enrollment invitations' })
  @ApiOkResponse({ description: 'Secret-free Fleet invitation page' })
  list(
    @Query() query: InvitationListDto,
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
        {
          actorId: principal.userId,
          actorRole: principal.role,
          requestId: getRequestId(request) ?? 'req-unknown',
        },
      );
      return new PaginatedResult([...page.items], {
        type: 'cursor',
        next_cursor: page.nextCursor,
      });
    });
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('fleet:rollout:execute')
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
  @ApiCreatedResponse({ description: 'Fleet invitation created.' })
  @ApiBadRequestResponse({
    description: 'Missing or malformed Idempotency-Key or request body.',
  })
  @ApiNotFoundResponse({ description: 'Node does not exist.' })
  @ApiConflictResponse({
    description: 'Node is not eligible or Fleet invitation conflict.',
  })
  @ApiServiceUnavailableResponse({ description: 'Fleet is unavailable.' })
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
        invitation_id: result.invitationId,
        node_id: result.nodeId,
        status: result.status,
        ...(result.expiresAt
          ? { expires_at: result.expiresAt.toISOString() }
          : {}),
        ...(result.invitationToken
          ? { invitation_token: result.invitationToken }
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
      if (error instanceof FleetUnavailableError) {
        throw new ServiceUnavailableException({ code: 'FLEET_UNAVAILABLE' });
      }
      if (error instanceof FleetProtocolError) {
        throw new BadGatewayException({ code: 'FLEET_INVALID_RESPONSE' });
      }
      throw error;
    }
  }

  @Delete(':invitationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions('fleet:rollout:execute')
  @ApiOperation({ summary: 'Cancel a pending Fleet enrollment invitation' })
  @ApiParam({ name: 'invitationId' })
  @ApiNoContentResponse({ description: 'Invitation cancelled.' })
  @ApiNotFoundResponse({ description: 'Invitation does not exist.' })
  @ApiConflictResponse({ description: 'Invitation cannot be cancelled.' })
  @ApiServiceUnavailableResponse({ description: 'Fleet is unavailable.' })
  async cancel(
    @Param() params: InvitationParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ): Promise<void> {
    await fleetResponse(() =>
      this.cancelInvitation.execute({
        invitationId: params.invitationId,
        actor: { actorId: principal.userId, requestId: getRequestId(request) },
      }),
    );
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

import {
  Controller,
  HttpCode,
  HttpException,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExtension,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  type SchemaObject,
} from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { CurrentHumanPrincipal, RequirePermissions } from '@modules/iam';
import { MappingProvisioningError } from '../application/provision-identity-mapping';
import { TicketIdentitySyncService } from '../application/ticket-identity-sync.service';
import { ZammadAgentProvisioningError } from '../application/zammad-agent-provisioning.port';
import {
  TicketActorDto,
  ticketProblem,
  ticketRequest,
} from './ticket.controller';

class UserIdParamDto extends createZodDto(
  z.strictObject({ user_id: z.uuid() }),
) {}

function envelope(properties: Record<string, SchemaObject>): SchemaObject {
  return {
    type: 'object',
    required: ['data', 'meta'],
    properties: {
      data: { type: 'object', properties, required: Object.keys(properties) },
      meta: {
        type: 'object',
        properties: {
          request_id: { type: 'string' },
          trace_id: { type: 'string' },
        },
      },
    },
  };
}

@ApiTags('Tickets')
@ApiBearerAuth('HumanAccessToken')
@Controller('tickets/identity-mappings')
export class TicketIdentityAdminController {
  constructor(private readonly syncService: TicketIdentitySyncService) {}

  @Post(':user_id/sync')
  @HttpCode(200)
  @RequirePermissions('user:manage')
  @ApiExtension('x-required-permissions', ['user:manage'])
  @ApiParam({ name: 'user_id', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({
    summary:
      'Synchronize one IAM user Ticket identity and Zammad Agent access immediately',
  })
  @ApiOkResponse({
    schema: envelope({
      user_id: { type: 'string', format: 'uuid' },
      action: {
        type: 'string',
        enum: ['created', 'reactivated', 'unchanged', 'revoked', 'noop'],
      },
      status: { type: 'string', enum: ['ACTIVE', 'REVOKED', 'NONE'] },
      zammad_user_id: { type: 'integer', nullable: true },
    }),
  })
  @ticketProblem(400, 'Invalid IAM user identifier.')
  @ticketProblem(401, 'Human session required.')
  @ticketProblem(403, 'Required IAM administration permission unavailable.')
  @ticketProblem(409, 'Ticket identity mapping conflict.')
  @ticketProblem(503, 'Ticket dependency unavailable.')
  resyncUser(
    @CurrentHumanPrincipal() actor: TicketActorDto,
    @Param() params: UserIdParamDto,
  ) {
    return ticketRequest(async () => {
      try {
        const result = await this.syncService.resyncUser(
          params.user_id,
          actor.userId,
        );
        return {
          user_id: result.userId,
          action: result.action,
          status: result.status,
          zammad_user_id: result.zammadUserId,
        };
      } catch (error) {
        if (
          error instanceof MappingProvisioningError &&
          error.code === 'CONFLICT'
        ) {
          throw new HttpException(
            { message: error.message, code: 'TICKET_IDENTITY_CONFLICT' },
            409,
          );
        }
        if (
          error instanceof ZammadAgentProvisioningError &&
          error.code === 'EXCLUDED_USER'
        ) {
          throw new HttpException(
            { message: error.message, code: 'TICKET_IDENTITY_CONFLICT' },
            409,
          );
        }
        throw error;
      }
    });
  }

  @Post('backfill')
  @HttpCode(200)
  @RequirePermissions('user:manage')
  @ApiExtension('x-required-permissions', ['user:manage'])
  @ApiOperation({
    summary:
      'Backfill Ticket identities and Zammad Agent access for all active eligible IAM users',
  })
  @ApiOkResponse({
    schema: envelope({
      total: { type: 'integer', minimum: 0 },
      created: { type: 'integer', minimum: 0 },
      reactivated: { type: 'integer', minimum: 0 },
      unchanged: { type: 'integer', minimum: 0 },
      failed: { type: 'integer', minimum: 0 },
      failures: {
        type: 'array',
        items: {
          type: 'object',
          required: ['user_id', 'code'],
          properties: {
            user_id: { type: 'string', format: 'uuid' },
            code: { type: 'string' },
          },
        },
      },
    }),
  })
  @ticketProblem(401, 'Human session required.')
  @ticketProblem(403, 'Required IAM administration permission unavailable.')
  @ticketProblem(503, 'Ticket dependency unavailable.')
  backfill(@CurrentHumanPrincipal() actor: TicketActorDto) {
    return ticketRequest(async () => {
      const summary = await this.syncService.backfillEligibleUsers(
        actor.userId,
      );
      return {
        total: summary.total,
        created: summary.created,
        reactivated: summary.reactivated,
        unchanged: summary.unchanged,
        failed: summary.failed,
        failures: summary.failures.map((item) => ({
          user_id: item.userId,
          code: item.code,
        })),
      };
    });
  }
}

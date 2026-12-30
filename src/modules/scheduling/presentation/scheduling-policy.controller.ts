import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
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
import { ApiSchemaVersion } from '@platform/http';
import { SchedulingPolicyUseCases } from '../application/scheduling-policy.use-cases';
import { mapSchedulingDomainError } from './scheduling-error.mapper';
import {
  UpdateSchedulingPolicyDto,
  parseSchedulingRequest,
  updateSchedulingPolicySchema,
} from './scheduling.schemas';

interface RequestWithCorrelation {
  readonly id?: string;
  readonly requestId?: string;
}

@ApiTags('Scheduling Policy')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@ApiSchemaVersion('1.0')
@Controller('scheduling/policy')
export class SchedulingPolicyController {
  constructor(private readonly policy: SchedulingPolicyUseCases) {}

  @Get()
  @RequirePermissions('scheduling:read')
  @ApiOperation({ summary: 'Get singleton Single-DC Scheduling Policy' })
  @ApiOkResponse({ description: 'Current Single-DC Scheduling Policy.' })
  async getPolicy() {
    try {
      return await this.policy.getPolicy();
    } catch (error) {
      throw mapSchedulingDomainError(error);
    }
  }

  @Put()
  @RequirePermissions('scheduling:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update singleton Single-DC Scheduling Policy' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOkResponse({ description: 'Updated Single-DC Scheduling Policy.' })
  async updatePolicy(
    @Body() rawBody: UpdateSchedulingPolicyDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const body = parseSchedulingRequest(updateSchedulingPolicySchema, rawBody);
    try {
      return await this.policy.updatePolicy(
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
}

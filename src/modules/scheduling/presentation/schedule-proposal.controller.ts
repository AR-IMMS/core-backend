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
  UseGuards,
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
import {
  ApiSchemaVersion,
  PublicRoute,
  createPaginatedResult,
} from '@platform/http';
import { ScheduleProposalUseCases } from '../application/schedule-proposal.use-cases';
import { SchedulingAgentTokenGuard } from './scheduling-agent-token.guard';
import {
  decodeCursor,
  encodeCursor,
  mapSchedulingDomainError,
} from './scheduling-error.mapper';
import {
  ApproveProposalDto,
  ListProposalsQueryDto,
  ProposalCallbackDto,
  ProposalParamsDto,
  ReasonDto,
  RequestProposalDto,
  TriggerScanDto,
  approveProposalSchema,
  listProposalsQuerySchema,
  parseSchedulingRequest,
  proposalCallbackSchema,
  proposalParamsSchema,
  reasonSchema,
  requestProposalSchema,
  triggerScanSchema,
} from './scheduling.schemas';

interface RequestWithCorrelation {
  readonly id?: string;
  readonly requestId?: string;
}

@ApiTags('Scheduling Proposals')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@ApiSchemaVersion('1.0')
@Controller('scheduling/proposals')
export class ScheduleProposalController {
  constructor(private readonly proposals: ScheduleProposalUseCases) {}

  @Get()
  @RequirePermissions('scheduling:read')
  @ApiOperation({ summary: 'List AI Scheduling Proposals' })
  @ApiOkResponse({ description: 'Cursor-paginated Schedule Proposals.' })
  async list(@Query() rawQuery: ListProposalsQueryDto) {
    const query = parseSchedulingRequest(listProposalsQuerySchema, rawQuery);
    const page = await this.proposals.list({
      afterProposalId: query.cursor ? decodeCursor(query.cursor) : undefined,
      pageSize: query.page_size,
      status: query.status,
      triggerSource: query.trigger_source,
      incidentId: query.incident_id,
    });
    return createPaginatedResult(page.items, {
      type: 'cursor',
      next_cursor: page.nextCursor ? encodeCursor(page.nextCursor) : null,
    });
  }

  @Get(':proposal_id')
  @RequirePermissions('scheduling:read')
  @ApiOperation({ summary: 'Get a single AI Scheduling Proposal' })
  @ApiOkResponse({ description: 'Schedule Proposal detail.' })
  async getById(@Param() rawParams: ProposalParamsDto) {
    const params = parseSchedulingRequest(proposalParamsSchema, rawParams);
    try {
      return await this.proposals.getById(params.proposal_id);
    } catch (error) {
      throw mapSchedulingDomainError(error);
    }
  }

  @Post('request')
  @RequirePermissions('scheduling:manage')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Request an On-Demand AI Schedule Proposal' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  async requestProposal(
    @Body() rawBody: RequestProposalDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const body = parseSchedulingRequest(requestProposalSchema, rawBody);
    try {
      return await this.proposals.requestProposal(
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

  @Post('scan')
  @RequirePermissions('scheduling:manage')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Trigger Proactive Scheduling Scan (Run Scan Now)' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  async triggerScan(
    @Body() rawBody: TriggerScanDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const body = parseSchedulingRequest(triggerScanSchema, rawBody ?? {});
    try {
      return await this.proposals.triggerProactiveScan(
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

  @Post('callback')
  @PublicRoute()
  @UseGuards(SchedulingAgentTokenGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Internal callback for AI Runtime Scheduling Proposal results',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  async submitCallback(
    @Body() rawBody: ProposalCallbackDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ) {
    const body = parseSchedulingRequest(proposalCallbackSchema, rawBody);
    try {
      return await this.proposals.submitCallback(
        body,
        idempotencyKey?.trim() || undefined,
      );
    } catch (error) {
      throw mapSchedulingDomainError(error);
    }
  }

  @Post(':proposal_id/approve')
  @RequirePermissions('scheduling:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '1-click Approve an AI Schedule Proposal into Maintenance Window',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  async approve(
    @Param() rawParams: ProposalParamsDto,
    @Body() rawBody: ApproveProposalDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseSchedulingRequest(proposalParamsSchema, rawParams);
    const body = parseSchedulingRequest(approveProposalSchema, rawBody);
    try {
      return await this.proposals.approve(
        params.proposal_id,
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

  @Post(':proposal_id/reject')
  @RequirePermissions('scheduling:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject an AI Schedule Proposal' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  async reject(
    @Param() rawParams: ProposalParamsDto,
    @Body() rawBody: ReasonDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseSchedulingRequest(proposalParamsSchema, rawParams);
    const body = parseSchedulingRequest(reasonSchema, rawBody);
    try {
      return await this.proposals.reject(
        params.proposal_id,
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

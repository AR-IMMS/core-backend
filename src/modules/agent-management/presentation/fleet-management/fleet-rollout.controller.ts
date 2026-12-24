import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiNoContentResponse,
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
import { FleetRolloutService } from '../../application/fleet/fleet-rollout.service';
import { fleetResponse } from '../fleet-enrollment/fleet-api-errors';
import {
  AgentIdParamsDto,
  AssignAgentBodyDto,
  CreateDeploymentBodyDto,
  CreatePolicyBodyDto,
  DeploymentIdParamsDto,
  DeploymentTargetParamsDto,
  ListDeploymentTargetsQueryDto,
  ListDeploymentsQueryDto,
  ListPoliciesQueryDto,
  PolicyIdParamsDto,
  RollbackAgentBodyDto,
  RollbackDeploymentTargetBodyDto,
  UpdatePolicyBodyDto,
} from './fleet-management.dto';
import {
  assertNoDeferredAbacOrTenant,
  buildFleetActor,
  requireIdempotencyKey,
} from './idempotency-key.util';

@ApiTags('Fleet Rollout & Policy')
@ApiBearerAuth('HumanAccessToken')
@Controller('fleet')
export class FleetRolloutController {
  constructor(private readonly rollout: FleetRolloutService) {}

  @Get('agents/:agentId/assignment')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'Get active assignment and convergence hashes' })
  @ApiParam({ name: 'agentId', required: true, type: String })
  @ApiOkResponse({ description: 'Active assignment and convergence hashes.' })
  getAssignment(
    @Param() params: AgentIdParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() =>
      this.rollout.getAssignment(
        params.agentId,
        buildFleetActor(principal, request),
      ),
    );
  }

  @Put('agents/:agentId/assignment')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermissions('fleet:rollout:execute')
  @ApiOperation({ summary: 'Assign a Revision to an Agent (MANUAL lock)' })
  @ApiParam({ name: 'agentId', required: true, type: String })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUIDv4 or ULID idempotency key.',
  })
  @ApiAcceptedResponse({ description: 'Agent assignment accepted.' })
  assignAgent(
    @Param() params: AgentIdParamsDto,
    @Body() body: AssignAgentBodyDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() => {
      assertNoDeferredAbacOrTenant(body);
      const idempotencyKey = requireIdempotencyKey(idempotencyKeyHeader);
      return this.rollout.assignAgent(
        {
          agentId: params.agentId,
          revisionId: body.revision_id,
          idempotencyKey,
        },
        buildFleetActor(principal, request, idempotencyKey),
      );
    });
  }

  @Post('agents/:agentId/assignment/rollback')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermissions('fleet:rollout:execute')
  @ApiOperation({ summary: 'Rollback single Agent to previous revision' })
  @ApiParam({ name: 'agentId', required: true, type: String })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUIDv4 or ULID idempotency key.',
  })
  @ApiAcceptedResponse({ description: 'Agent rollback accepted.' })
  rollbackAgent(
    @Param() params: AgentIdParamsDto,
    @Body() body: RollbackAgentBodyDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() => {
      assertNoDeferredAbacOrTenant(body);
      const idempotencyKey = requireIdempotencyKey(idempotencyKeyHeader);
      return this.rollout.rollbackAgent(
        {
          agentId: params.agentId,
          targetRevisionId: body.target_revision_id,
          idempotencyKey,
        },
        buildFleetActor(principal, request, idempotencyKey),
      );
    });
  }

  @Delete('agents/:agentId/assignment/manual-lock')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('fleet:rollout:execute')
  @ApiOperation({ summary: 'Release MANUAL ownership lock on an Agent' })
  @ApiParam({ name: 'agentId', required: true, type: String })
  @ApiOkResponse({ description: 'MANUAL ownership lock released.' })
  releaseManualOwnership(
    @Param() params: AgentIdParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() =>
      this.rollout.releaseManualOwnership(
        params.agentId,
        buildFleetActor(principal, request),
      ),
    );
  }

  @Post('deployments')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermissions('fleet:rollout:execute')
  @ApiOperation({ summary: 'Create a Bulk Deployment snapshot' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUIDv4 or ULID idempotency key.',
  })
  @ApiAcceptedResponse({ description: 'Bulk Deployment created and queued.' })
  createDeployment(
    @Body() body: CreateDeploymentBodyDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(async () => {
      assertNoDeferredAbacOrTenant(body);
      const idempotencyKey = requireIdempotencyKey(idempotencyKeyHeader);
      const res = await this.rollout.createDeployment(
        {
          revisionId: body.revision_id,
          targetAgentIds: body.target_agent_ids,
          forceOverride: body.force_override,
          idempotencyKey,
          targetQuery: body.target_query,
          canaryPercent: body.canary_percent,
          strategy: body.strategy,
          scheduledAt: body.scheduled_at
            ? new Date(body.scheduled_at)
            : undefined,
          autoRollback: body.auto_rollback,
          waveSize: body.wave_size,
          failureThresholdPercent: body.failure_threshold_percent,
        },
        buildFleetActor(principal, request, idempotencyKey),
      );
      return {
        ...res.deployment,
        total_targets: res.deployment.summary.total,
        deduplicated: res.deduplicated,
      };
    });
  }

  @Get('deployments')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'List Bulk Deployments' })
  @ApiOkResponse({ description: 'Cursor-paginated Bulk Deployments.' })
  listDeployments(
    @Query() query: ListDeploymentsQueryDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(async () => {
      const page = await this.rollout.listDeployments(
        {
          cursor: query.cursor,
          limit: query.limit,
          status: query.status,
          configId: query.config_id,
          revisionId: query.revision_id,
        },
        buildFleetActor(principal, request),
      );
      return new PaginatedResult([...page.items], {
        type: 'cursor',
        next_cursor: page.next_cursor,
      });
    });
  }

  @Get('deployments/:deploymentId')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'Read one Bulk Deployment summary and wave status' })
  @ApiParam({ name: 'deploymentId', required: true, type: String })
  @ApiOkResponse({ description: 'Bulk Deployment summary and wave status.' })
  getDeployment(
    @Param() params: DeploymentIdParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() =>
      this.rollout.getDeployment(
        params.deploymentId,
        buildFleetActor(principal, request),
      ),
    );
  }

  @Get('deployments/:deploymentId/targets')
  @RequirePermissions('fleet:read')
  @ApiOperation({
    summary: 'List paginated target statuses for a Bulk Deployment',
  })
  @ApiParam({ name: 'deploymentId', required: true, type: String })
  @ApiOkResponse({
    description: 'Cursor-paginated Bulk Deployment targets.',
  })
  listDeploymentTargets(
    @Param() params: DeploymentIdParamsDto,
    @Query() query: ListDeploymentTargetsQueryDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(async () => {
      const page = await this.rollout.listDeploymentTargets(
        {
          deploymentId: params.deploymentId,
          cursor: query.cursor,
          limit: query.limit ?? 50,
          waveIndex: query.wave_index,
          state: query.state,
          assignmentState: query.assignment_state,
        },
        buildFleetActor(principal, request),
      );
      return new PaginatedResult([...page.items], {
        type: 'cursor',
        next_cursor: page.next_cursor,
      });
    });
  }

  @Post('deployments/:deploymentId/resume')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermissions('fleet:rollout:execute')
  @ApiOperation({ summary: 'Resume a PAUSED Bulk Deployment' })
  @ApiParam({ name: 'deploymentId', required: true, type: String })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUIDv4 or ULID idempotency key.',
  })
  @ApiAcceptedResponse({ description: 'Bulk Deployment resumed and queued.' })
  resumeDeployment(
    @Param() params: DeploymentIdParamsDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() => {
      const idempotencyKey = requireIdempotencyKey(idempotencyKeyHeader);
      return this.rollout.resumeDeployment(
        {
          deploymentId: params.deploymentId,
          idempotencyKey,
        },
        buildFleetActor(principal, request, idempotencyKey),
      );
    });
  }

  @Post('deployments/:deploymentId/cancel')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermissions('fleet:rollout:execute')
  @ApiOperation({
    summary: 'Cancel a SCHEDULED, PAUSED, or IN_PROGRESS Bulk Deployment',
  })
  @ApiParam({ name: 'deploymentId', required: true, type: String })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUIDv4 or ULID idempotency key.',
  })
  @ApiAcceptedResponse({ description: 'Bulk Deployment cancelled.' })
  cancelDeployment(
    @Param() params: DeploymentIdParamsDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() => {
      const idempotencyKey = requireIdempotencyKey(idempotencyKeyHeader);
      return this.rollout.cancelDeployment(
        {
          deploymentId: params.deploymentId,
          idempotencyKey,
        },
        buildFleetActor(principal, request, idempotencyKey),
      );
    });
  }

  @Post('deployments/:deploymentId/targets/:agentId/rollback')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermissions('fleet:rollout:execute')
  @ApiOperation({ summary: 'Rollback a single target within a Deployment' })
  @ApiParam({ name: 'deploymentId', required: true, type: String })
  @ApiParam({ name: 'agentId', required: true, type: String })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUIDv4 or ULID idempotency key.',
  })
  @ApiAcceptedResponse({ description: 'Deployment target rollback accepted.' })
  rollbackDeploymentTarget(
    @Param() params: DeploymentTargetParamsDto,
    @Body() body: RollbackDeploymentTargetBodyDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() => {
      assertNoDeferredAbacOrTenant(body);
      const idempotencyKey = requireIdempotencyKey(idempotencyKeyHeader);
      return this.rollout.rollbackDeploymentTarget(
        {
          deploymentId: params.deploymentId,
          agentId: params.agentId,
          idempotencyKey,
          atomicAll: body.atomic_all,
        },
        buildFleetActor(principal, request, idempotencyKey),
      );
    });
  }

  @Post('policies')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions('fleet:policy:write')
  @ApiOperation({ summary: 'Create an exact-match Fleet Policy' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Optional idempotency key.',
  })
  @ApiCreatedResponse({
    description: 'Fleet Policy created and evaluated against matching Agents.',
  })
  createPolicy(
    @Body() body: CreatePolicyBodyDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(async () => {
      assertNoDeferredAbacOrTenant(body);
      const res = await this.rollout.createPolicy(
        {
          name: body.name,
          selector: body.selector,
          desiredRevisionId: body.desired_revision_id,
          enabled: body.enabled,
          idempotencyKey: idempotencyKeyHeader?.trim() || undefined,
          selectorCel: body.selector_cel,
          priority: body.priority,
          remediationScript: body.remediation_script,
        },
        buildFleetActor(principal, request),
      );
      return {
        ...res.policy,
        matched_agents: res.matched_agents,
        overridden_warnings: res.overridden_warnings,
        overridden_manual_agents: res.overridden_manual_agents,
      };
    });
  }

  @Get('policies')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'List Fleet Policies with live counts' })
  @ApiOkResponse({ description: 'Cursor-paginated Fleet Policies.' })
  listPolicies(
    @Query() query: ListPoliciesQueryDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(async () => {
      const page = await this.rollout.listPolicies(
        { cursor: query.cursor, limit: query.limit, enabled: query.enabled },
        buildFleetActor(principal, request),
      );
      return new PaginatedResult([...page.items], {
        type: 'cursor',
        next_cursor: page.next_cursor,
      });
    });
  }

  @Get('policies/:policyId')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'Read one Policy and matched/override breakdown' })
  @ApiParam({ name: 'policyId', required: true, type: String })
  @ApiOkResponse({
    description: 'Fleet Policy and matched/overridden breakdown.',
  })
  getPolicy(
    @Param() params: PolicyIdParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(async () => {
      const res = await this.rollout.getPolicy(
        params.policyId,
        buildFleetActor(principal, request),
      );
      return {
        ...res.policy,
        matched_agents: res.matched_agents,
        overridden_warnings: res.overridden_warnings,
        overridden_manual_agents: res.overridden_manual_agents,
      };
    });
  }

  @Patch('policies/:policyId')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('fleet:policy:write')
  @ApiOperation({ summary: 'Update Policy selector, revision, or state' })
  @ApiParam({ name: 'policyId', required: true, type: String })
  @ApiOkResponse({ description: 'Fleet Policy updated.' })
  updatePolicy(
    @Param() params: PolicyIdParamsDto,
    @Body() body: UpdatePolicyBodyDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() => {
      assertNoDeferredAbacOrTenant(body);
      return this.rollout.updatePolicy(
        {
          policyId: params.policyId,
          name: body.name,
          selector: body.selector,
          clearSelector: body.clear_selector,
          desiredRevisionId: body.desired_revision_id,
          enabled: body.enabled,
          selectorCel: body.selector_cel,
          clearSelectorCel: body.clear_selector_cel,
          priority: body.priority,
          remediationScript: body.remediation_script,
        },
        buildFleetActor(principal, request),
      );
    });
  }

  @Delete('policies/:policyId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermissions('fleet:policy:write')
  @ApiOperation({ summary: 'Delete a Policy without mutating running configs' })
  @ApiParam({ name: 'policyId', required: true, type: String })
  @ApiNoContentResponse({ description: 'Fleet Policy deleted.' })
  deletePolicy(
    @Param() params: PolicyIdParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() =>
      this.rollout.deletePolicy(
        params.policyId,
        buildFleetActor(principal, request),
      ),
    );
  }
}

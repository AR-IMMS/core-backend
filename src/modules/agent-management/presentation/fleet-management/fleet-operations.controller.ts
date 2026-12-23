import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  CurrentHumanPrincipal,
  RequirePermissions,
  type AuthenticatedHumanContext,
} from '@modules/iam';
import { FleetOperationsService } from '../../application/fleet/fleet-operations.service';
import { fleetResponse } from '../fleet-enrollment/fleet-api-errors';
import {
  AgentIdParamsDto,
  CaptureSnapshotBodyDto,
  GetDiagnosticsQueryDto,
  PreviewProcessorBodyDto,
  RestartCollectorBodyDto,
} from './fleet-management.dto';
import {
  assertNoDeferredAbacOrTenant,
  buildFleetActor,
  requireIdempotencyKey,
} from './idempotency-key.util';

@ApiTags('Fleet Operations')
@ApiBearerAuth('HumanAccessToken')
@Controller('fleet')
export class FleetOperationsController {
  constructor(private readonly operations: FleetOperationsService) {}

  @Post('agents/:agentId/snapshots')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('fleet:ops:execute')
  @ApiOperation({ summary: 'Capture bounded live telemetry snapshot items' })
  @ApiParam({ name: 'agentId', required: true, type: String })
  @ApiOkResponse({ description: 'Bounded telemetry snapshot captured.' })
  captureSnapshot(
    @Param() params: AgentIdParamsDto,
    @Body() body: CaptureSnapshotBodyDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() => {
      assertNoDeferredAbacOrTenant(body);
      return this.operations.captureSnapshot(
        {
          agentId: params.agentId,
          pipeline: body.pipeline,
          maxItems: body.max_items,
          timeoutMs: body.timeout_ms,
          continuousStream: body.continuous_stream,
          persistSamples: body.persist_samples,
        },
        buildFleetActor(principal, request),
      );
    });
  }

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('fleet:ops:execute')
  @ApiOperation({ summary: 'Run isolated draft processor preview on snapshot' })
  @ApiOkResponse({ description: 'Draft processor preview result.' })
  previewProcessor(
    @Body() body: PreviewProcessorBodyDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() => {
      assertNoDeferredAbacOrTenant(body);
      return this.operations.previewProcessor(
        {
          signal: body.signal,
          snapshotItems: body.snapshot_items,
          draftProcessorYaml: body.draft_processor_yaml,
          multiBatch: body.multi_batch,
        },
        buildFleetActor(principal, request),
      );
    });
  }

  @Get('agents/:agentId/diagnostics')
  @RequirePermissions('fleet:read')
  @ApiOperation({ summary: 'Get component health and redacted bounded logs' })
  @ApiParam({ name: 'agentId', required: true, type: String })
  @ApiOkResponse({
    description: 'Component health and redacted bounded error logs.',
  })
  getDiagnostics(
    @Param() params: AgentIdParamsDto,
    @Query() query: GetDiagnosticsQueryDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
  ) {
    return fleetResponse(() =>
      this.operations.getAgentDiagnostics(
        {
          agentId: params.agentId,
          maxLogLines: query.max_log_lines,
          timeoutMs: query.timeout_ms,
          followStream: query.follow_stream,
          includePprof: query.include_pprof,
          remoteShell: query.remote_shell,
        },
        buildFleetActor(principal, request),
      ),
    );
  }

  @Post('agents/:agentId/restart')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermissions('fleet:ops:execute')
  @ApiOperation({ summary: 'Trigger verified native OpAMP Collector restart' })
  @ApiParam({ name: 'agentId', required: true, type: String })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'UUIDv4 or ULID idempotency key.',
  })
  @ApiAcceptedResponse({
    description: 'Collector restart operation accepted.',
    headers: {
      Location: {
        description: 'Relative path to poll the restart operation status.',
        schema: { type: 'string' },
      },
    },
  })
  restartCollector(
    @Param() params: AgentIdParamsDto,
    @Body() body: RestartCollectorBodyDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { id?: unknown },
    @Res({ passthrough: true }) response: Response,
  ) {
    return fleetResponse(async () => {
      assertNoDeferredAbacOrTenant(body);
      const isBinaryUpgrade =
        body.upgrade_binary === true ||
        (body.target_version !== undefined &&
          body.target_version.trim() !== '');
      if (
        isBinaryUpgrade &&
        !principal.effectivePermissions.includes('fleet:rollout:execute')
      ) {
        throw new ForbiddenException({
          code: 'INSUFFICIENT_PERMISSIONS',
          message: 'Binary upgrade requires fleet:rollout:execute permission.',
        });
      }
      const idempotencyKey = requireIdempotencyKey(idempotencyKeyHeader);
      const res = await this.operations.restartCollector(
        {
          agentId: params.agentId,
          idempotencyKey,
          hostReboot: body.host_reboot,
          upgradeBinary: body.upgrade_binary,
          targetVersion: body.target_version,
        },
        buildFleetActor(principal, request, idempotencyKey),
      );
      response.setHeader(
        'Location',
        `/api/v1/fleet/operations/${res.operation_id}`,
      );
      return res;
    });
  }
}

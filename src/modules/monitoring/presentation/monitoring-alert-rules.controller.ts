import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  CurrentHumanPrincipal,
  RequirePermissions,
  type AuthenticatedHumanContext,
} from '@modules/iam';
import { ApiSchemaVersion, createPaginatedResult } from '@platform/http';
import { AlertRulesUseCases } from '../application/alert-rules.use-cases';
import {
  AlertRuleNotFoundError,
  AlertRuleThresholdNotEditableError,
  GrafanaUpstreamUnavailableError,
} from '../domain/alert-rule';
import {
  AlertRuleParamsDto,
  alertRuleParamsSchema,
  ListAlertRulesQueryDto,
  listAlertRulesQuerySchema,
  parseMonitoringRequest,
  UpdateAlertRuleDto,
  updateAlertRuleSchema,
} from './monitoring.schemas';

interface RequestWithCorrelation {
  readonly id?: string;
  readonly requestId?: string;
}

function encodeAlertRuleCursor(ruleUid: string): string {
  return Buffer.from(JSON.stringify({ rule_uid: ruleUid }), 'utf-8').toString(
    'base64url',
  );
}

function decodeAlertRuleCursor(cursor: string): string {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf-8'),
    );
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'rule_uid' in parsed &&
      typeof parsed.rule_uid === 'string' &&
      (parsed as { rule_uid: string }).rule_uid.trim().length > 0
    ) {
      return (parsed as { rule_uid: string }).rule_uid.trim();
    }
  } catch {
    // Fall through to BadRequestException
  }
  throw new BadRequestException({ message: 'Invalid pagination cursor' });
}

function mapAlertRuleError(error: unknown): never {
  if (error instanceof AlertRuleNotFoundError) {
    throw new NotFoundException({ message: error.message });
  }
  if (error instanceof AlertRuleThresholdNotEditableError) {
    throw new UnprocessableEntityException({
      message: error.message,
      code: 'ALERT_RULE_THRESHOLD_NOT_EDITABLE',
      grafana_url: error.grafanaUrl,
    });
  }
  if (error instanceof GrafanaUpstreamUnavailableError) {
    throw new BadGatewayException({
      message: error.message,
      code: 'GRAFANA_UPSTREAM_UNAVAILABLE',
    });
  }
  throw error;
}

@ApiTags('Monitoring Alert Rules')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@ApiSchemaVersion('1.0')
@Controller('monitoring/alert-rules')
export class MonitoringAlertRulesController {
  constructor(private readonly alertRules: AlertRulesUseCases) {}

  @Get()
  @RequirePermissions('monitoring:read')
  @ApiOperation({
    summary: 'List live Grafana Unified Alerting rules (simplified view)',
  })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiQuery({
    name: 'page_size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
  })
  @ApiQuery({ name: 'state', required: false, enum: ['ACTIVE', 'PAUSED'] })
  @ApiQuery({
    name: 'severity',
    required: false,
    enum: ['critical', 'high', 'medium', 'low', 'info'],
  })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiOkResponse({ description: 'Paginated list of simplified alert rules.' })
  @ApiBadGatewayResponse({ description: 'Grafana upstream unavailable.' })
  async list(@Query() rawQuery: ListAlertRulesQueryDto) {
    const query = parseMonitoringRequest(
      listAlertRulesQuerySchema,
      rawQuery,
      'Invalid alert rules query',
    );
    try {
      const page = await this.alertRules.list({
        cursor: query.cursor ? decodeAlertRuleCursor(query.cursor) : undefined,
        pageSize: query.page_size,
        state: query.state,
        severity: query.severity,
        search: query.search,
      });
      return createPaginatedResult(page.items, {
        type: 'cursor',
        next_cursor: page.nextCursor
          ? encodeAlertRuleCursor(page.nextCursor)
          : null,
      });
    } catch (error) {
      mapAlertRuleError(error);
    }
  }

  @Get(':rule_uid')
  @RequirePermissions('monitoring:read')
  @ApiOperation({ summary: 'Get a single Grafana alert rule detail' })
  @ApiOkResponse({ description: 'Simplified Grafana alert rule detail.' })
  @ApiNotFoundResponse({ description: 'Grafana alert rule not found.' })
  @ApiBadGatewayResponse({ description: 'Grafana upstream unavailable.' })
  async getByUid(@Param() rawParams: AlertRuleParamsDto) {
    const params = parseMonitoringRequest(
      alertRuleParamsSchema,
      rawParams,
      'Invalid rule_uid',
    );
    try {
      return await this.alertRules.getByUid(params.rule_uid);
    } catch (error) {
      mapAlertRuleError(error);
    }
  }

  @Patch(':rule_uid')
  @RequirePermissions('monitoring:manage')
  @ApiOperation({
    summary: 'Update simple parameters of an existing Grafana alert rule',
  })
  @ApiOkResponse({ description: 'Updated Grafana alert rule detail.' })
  @ApiBadRequestResponse({ description: 'Invalid update payload.' })
  @ApiNotFoundResponse({ description: 'Grafana alert rule not found.' })
  @ApiUnprocessableEntityResponse({
    description:
      'Rule uses a complex query or condition; edit threshold directly in Grafana.',
  })
  @ApiBadGatewayResponse({ description: 'Grafana upstream unavailable.' })
  async update(
    @Param() rawParams: AlertRuleParamsDto,
    @Body() rawBody: UpdateAlertRuleDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseMonitoringRequest(
      alertRuleParamsSchema,
      rawParams,
      'Invalid rule_uid',
    );
    const body = parseMonitoringRequest(
      updateAlertRuleSchema,
      rawBody,
      'Invalid alert rule update payload',
    );
    try {
      return await this.alertRules.update(
        params.rule_uid,
        {
          title: body.title,
          summary: body.summary,
          forDuration: body.for_duration,
          severity: body.severity,
          state: body.state,
          threshold: body.threshold,
        },
        this.toActor(principal, request),
      );
    } catch (error) {
      mapAlertRuleError(error);
    }
  }

  @Post(':rule_uid/pause')
  @RequirePermissions('monitoring:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pause an active Grafana alert rule' })
  @ApiOkResponse({ description: 'Paused Grafana alert rule detail.' })
  @ApiNotFoundResponse({ description: 'Grafana alert rule not found.' })
  @ApiBadGatewayResponse({ description: 'Grafana upstream unavailable.' })
  async pause(
    @Param() rawParams: AlertRuleParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseMonitoringRequest(
      alertRuleParamsSchema,
      rawParams,
      'Invalid rule_uid',
    );
    try {
      return await this.alertRules.pause(
        params.rule_uid,
        this.toActor(principal, request),
      );
    } catch (error) {
      mapAlertRuleError(error);
    }
  }

  @Post(':rule_uid/resume')
  @RequirePermissions('monitoring:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resume a paused Grafana alert rule' })
  @ApiOkResponse({ description: 'Resumed Grafana alert rule detail.' })
  @ApiNotFoundResponse({ description: 'Grafana alert rule not found.' })
  @ApiBadGatewayResponse({ description: 'Grafana upstream unavailable.' })
  async resume(
    @Param() rawParams: AlertRuleParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const params = parseMonitoringRequest(
      alertRuleParamsSchema,
      rawParams,
      'Invalid rule_uid',
    );
    try {
      return await this.alertRules.resume(
        params.rule_uid,
        this.toActor(principal, request),
      );
    } catch (error) {
      mapAlertRuleError(error);
    }
  }

  private toActor(
    principal: AuthenticatedHumanContext,
    request: RequestWithCorrelation,
  ) {
    const requestId = request.requestId ?? request.id;
    return {
      type: 'human' as const,
      id: principal.userId,
      context: requestId ? { request_id: requestId } : undefined,
    };
  }
}

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { RequirePermissions } from '@modules/iam';
import { PublicRoute } from '@platform/http/api';
import { createPaginatedResult } from '@platform/http/api/pagination/paginated-result';
import {
  AlertIdempotencyConflictError,
  IngestAlertsUseCase,
} from '../application/ingest-alerts.use-case';
import { ListAlertsUseCase } from '../application/list-alerts.use-case';
import type { NormalizedAlertRecord } from '../domain/normalized-alert';
import { mapGrafanaWebhookToAlertBatch } from './grafana-alert.mapper';
import { GrafanaWebhookGuard } from './grafana-webhook.guard';
import {
  GrafanaWebhookDto,
  grafanaWebhookSchema,
  ListAlertsQueryDto,
  listAlertsQuerySchema,
  parseMonitoringRequest,
} from './monitoring.schemas';

@ApiTags('Monitoring')
@Controller('monitoring')
export class MonitoringController {
  constructor(
    private readonly ingestAlerts: IngestAlertsUseCase,
    private readonly listAlertsUseCase: ListAlertsUseCase,
  ) {}

  @Post('alerts/grafana')
  @PublicRoute()
  @UseGuards(GrafanaWebhookGuard)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Ingest Grafana Unified Alerting webhook payload',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Optional idempotency key for webhook retries.',
  })
  @ApiResponse({
    status: 202,
    description: 'Alerts normalized and asset-linked.',
  })
  @ApiBadRequestResponse({ description: 'Invalid Grafana webhook payload.' })
  @ApiUnauthorizedResponse({
    description: 'Missing or invalid webhook bearer token.',
  })
  @ApiConflictResponse({
    description: 'Idempotency-Key reused with a different payload.',
  })
  async ingestGrafana(
    @Body() rawBody: GrafanaWebhookDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @Req() request: { readonly id?: string; readonly requestId?: string },
  ) {
    const body = parseMonitoringRequest(
      grafanaWebhookSchema,
      rawBody,
      'Invalid Grafana webhook payload',
    );
    const idempotencyKey = idempotencyKeyHeader?.trim() || undefined;
    const requestId =
      request.requestId ??
      (typeof request.id === 'string' ? request.id : undefined);
    try {
      return await this.ingestAlerts.execute(
        mapGrafanaWebhookToAlertBatch(
          {
            status: body.status,
            receiver: body.receiver,
            alerts: body.alerts,
          },
          {
            idempotencyKey,
            requestContext: requestId ? { request_id: requestId } : undefined,
            now: new Date(),
          },
        ),
      );
    } catch (error) {
      if (error instanceof AlertIdempotencyConflictError) {
        throw new ConflictException({ message: error.message });
      }
      throw error;
    }
  }

  @Get('alerts')
  @RequirePermissions('monitoring:read')
  @ApiBearerAuth('HumanAccessToken')
  @ApiOperation({
    summary: 'List normalized monitoring alerts with Asset-Link status',
  })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiQuery({
    name: 'page_size',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
  })
  @ApiQuery({ name: 'incident_id', required: false, type: String })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['firing', 'resolved'],
  })
  @ApiQuery({
    name: 'link_status',
    required: false,
    enum: ['LINKED', 'UNRESOLVED'],
  })
  @ApiQuery({
    name: 'signal_class',
    required: false,
    enum: ['metric', 'log', 'trace', 'availability', 'anomaly'],
  })
  @ApiQuery({ name: 'asset_ref', required: false, type: String })
  @ApiQuery({ name: 'suppressed', required: false, type: Boolean })
  @ApiOkResponse({ description: 'Cursor-paginated normalized alerts.' })
  @ApiUnauthorizedResponse({
    description: 'Access token is missing or invalid.',
  })
  async listAlerts(@Query() rawQuery: ListAlertsQueryDto) {
    const query = parseMonitoringRequest(
      listAlertsQuerySchema,
      rawQuery,
      'Invalid monitoring alert list query',
    );
    const afterAlertId = query.cursor
      ? decodeAlertCursor(query.cursor)
      : undefined;
    const page = await this.listAlertsUseCase.execute({
      afterAlertId,
      pageSize: query.page_size,
      incidentId: query.incident_id,
      status: query.status,
      linkStatus: query.link_status,
      signalClass: query.signal_class,
      assetRef: query.asset_ref,
      suppressed: query.suppressed,
    });
    return createPaginatedResult(page.alerts.map(serializeAlert), {
      type: 'cursor',
      next_cursor: page.nextCursorAlertId
        ? encodeAlertCursor(page.nextCursorAlertId)
        : null,
    });
  }
}

function serializeAlert(alert: NormalizedAlertRecord) {
  return {
    alert_id: alert.alertId,
    fingerprint: alert.fingerprint,
    rule_uid: alert.ruleUid,
    signal_class: alert.signalClass,
    asset_ref: alert.assetRef,
    link_status: alert.linkStatus,
    suppressed: alert.suppressed,
    suppression_reason: alert.suppressionReason,
    maintenance_window_id: alert.maintenanceWindowId ?? null,
    incident_id: alert.incidentId,
    severity: alert.severity,
    status: alert.status,
    starts_at: alert.startsAt.toISOString(),
    ends_at: alert.endsAt ? alert.endsAt.toISOString() : null,
    last_seen_at: alert.lastSeenAt.toISOString(),
    occurrence_count: alert.occurrenceCount,
    labels: alert.labels,
  };
}

function encodeAlertCursor(alertId: string): string {
  return Buffer.from(JSON.stringify({ alert_id: alertId }), 'utf8').toString(
    'base64url',
  );
}

function decodeAlertCursor(cursor: string): string {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      Object.keys(parsed).length !== 1 ||
      !('alert_id' in parsed) ||
      typeof parsed.alert_id !== 'string' ||
      parsed.alert_id.trim().length === 0
    ) {
      throw new Error('invalid cursor');
    }
    return parsed.alert_id;
  } catch {
    throw new BadRequestException('Monitoring alert cursor is invalid');
  }
}

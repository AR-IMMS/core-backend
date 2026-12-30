import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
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
import { ZodError } from 'zod';
import { NotificationChannelUseCases } from '../application/notification-channel.use-cases';
import type {
  NotificationChannel,
  NotificationDeliveryRecord,
} from '../domain/notification-channel';
import {
  channelParamsSchema,
  CreateNotificationChannelDto,
  createNotificationChannelSchema,
  listDeliveriesQuerySchema,
  ListNotificationDeliveriesQueryDto,
  NotificationChannelParamsDto,
  UpdateNotificationChannelDto,
  updateNotificationChannelSchema,
} from './notification-channels.schemas';

@ApiTags('Notifications')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@Controller()
export class NotificationChannelsController {
  constructor(private readonly useCases: NotificationChannelUseCases) {}

  @Get('notification-channels')
  @RequirePermissions('monitoring:read')
  @ApiOperation({ summary: 'List configured notification channels' })
  @ApiOkResponse({ description: 'List of notification channels.' })
  async list() {
    const channels = await this.useCases.listChannels();
    return channels.map(serializeChannel);
  }

  @Post('notification-channels')
  @RequirePermissions('monitoring:manage')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a notification channel (email/telegram)' })
  @ApiCreatedResponse({ description: 'Notification channel created.' })
  async create(
    @Body() rawBody: CreateNotificationChannelDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
  ) {
    const body = parseOrThrow(createNotificationChannelSchema, rawBody);
    const channel = await this.useCases.createChannel({
      name: body.name,
      type: body.type,
      enabled: body.enabled,
      recipients: {
        emails: body.recipients.emails,
        telegramChatIds: body.recipients.telegram_chat_ids,
        roleTargets: body.recipients.role_targets,
      },
      routing: {
        eventTypes: body.routing.event_types,
        minSeverity: body.routing.min_severity,
        siteIds: body.routing.site_ids,
      },
      cooldownSeconds: body.cooldown_seconds,
      actorId: principal.userId,
    });
    return serializeChannel(channel);
  }

  @Patch('notification-channels/:channel_id')
  @RequirePermissions('monitoring:manage')
  @ApiOperation({ summary: 'Update a notification channel' })
  @ApiOkResponse({ description: 'Notification channel updated.' })
  async update(
    @Param() rawParams: NotificationChannelParamsDto,
    @Body() rawBody: UpdateNotificationChannelDto,
  ) {
    const params = parseOrThrow(channelParamsSchema, rawParams);
    const body = parseOrThrow(updateNotificationChannelSchema, rawBody);
    const channel = await this.useCases.updateChannel({
      channelId: params.channel_id,
      name: body.name,
      enabled: body.enabled,
      recipients: body.recipients
        ? {
            emails: body.recipients.emails,
            telegramChatIds: body.recipients.telegram_chat_ids,
            roleTargets: body.recipients.role_targets,
          }
        : undefined,
      routing: body.routing
        ? {
            eventTypes: body.routing.event_types,
            minSeverity: body.routing.min_severity,
            siteIds: body.routing.site_ids,
          }
        : undefined,
      cooldownSeconds: body.cooldown_seconds,
    });
    return serializeChannel(channel);
  }

  @Delete('notification-channels/:channel_id')
  @RequirePermissions('monitoring:manage')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a notification channel' })
  @ApiNoContentResponse({ description: 'Notification channel deleted.' })
  async remove(
    @Param() rawParams: NotificationChannelParamsDto,
  ): Promise<void> {
    const params = parseOrThrow(channelParamsSchema, rawParams);
    await this.useCases.deleteChannel(params.channel_id);
  }

  @Post('notification-channels/:channel_id/test')
  @RequirePermissions('monitoring:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send a synthetic test notification via channel' })
  @ApiOkResponse({ description: 'Test delivery outcome.' })
  async sendTest(
    @Param() rawParams: NotificationChannelParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
  ) {
    const params = parseOrThrow(channelParamsSchema, rawParams);
    const result = await this.useCases.sendTest(
      params.channel_id,
      principal.userId,
    );
    return {
      delivery_id: result.deliveryId,
      status: result.status,
      error_code: result.errorCode,
    };
  }

  @Get('notification-deliveries')
  @RequirePermissions('monitoring:read')
  @ApiOperation({ summary: 'List recent notification delivery records' })
  @ApiOkResponse({ description: 'Recent notification deliveries.' })
  async listDeliveries(@Query() rawQuery: ListNotificationDeliveriesQueryDto) {
    const query = parseOrThrow(listDeliveriesQuerySchema, rawQuery);
    const records = await this.useCases.listDeliveries(query.limit);
    return records.map(serializeDelivery);
  }
}

function serializeChannel(channel: NotificationChannel) {
  return {
    channel_id: channel.channelId,
    name: channel.name,
    type: channel.type,
    enabled: channel.enabled,
    recipients: {
      emails: [...channel.recipients.emails],
      telegram_chat_ids: [...channel.recipients.telegramChatIds],
      role_targets: [...channel.recipients.roleTargets],
    },
    routing: {
      event_types: [...channel.routing.eventTypes],
      min_severity: channel.routing.minSeverity,
      site_ids: [...channel.routing.siteIds],
    },
    cooldown_seconds: channel.cooldownSeconds,
    created_by: channel.createdBy,
    created_at: channel.createdAt.toISOString(),
    updated_at: channel.updatedAt.toISOString(),
  };
}

function serializeDelivery(record: NotificationDeliveryRecord) {
  return {
    delivery_id: record.deliveryId,
    channel_id: record.channelId,
    channel_type: record.channelType,
    event_type: record.eventType,
    incident_id: record.incidentId,
    severity: record.severity,
    status: record.status,
    error_code: record.errorCode,
    provider_message_id: record.providerMessageId,
    sent_at: record.sentAt.toISOString(),
  };
}

function parseOrThrow<T>(
  schema: { parse(input: unknown): T },
  raw: unknown,
): T {
  try {
    return schema.parse(raw);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new BadRequestException({
        message: 'Invalid notification request',
      });
    }
    throw error;
  }
}

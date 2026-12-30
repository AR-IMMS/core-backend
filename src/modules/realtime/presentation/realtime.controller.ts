import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Header,
  Headers,
  Optional,
  Query,
  Sse,
  type MessageEvent,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  AuthenticatedOnly,
  CurrentHumanPrincipal,
  type AuthenticatedHumanContext,
  type PermissionCode,
} from '@modules/iam';
import { RawResponse } from '@platform/http/api';
import { MetricsService } from '@platform/observability/metrics';
import {
  isRealtimeTopic,
  RealtimeEventBusService,
  type RealtimeTopic,
} from '@platform/realtime';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import type { Observable } from 'rxjs';

const realtimeStreamQuerySchema = z
  .object({
    topics: z.string().trim().max(512).optional(),
    last_event_id: z.string().trim().max(128).optional(),
  })
  .strict();

class RealtimeStreamQueryDto extends createZodDto(realtimeStreamQuerySchema) {}

const TOPIC_PERMISSION_MAP: Readonly<Record<RealtimeTopic, PermissionCode>> = {
  incidents: 'incident:read',
  'fleet.agents': 'fleet:read',
  'fleet.deployments': 'fleet:read',
  'fleet.operations': 'fleet:read',
  maintenance: 'maintenance:read',
  notifications: 'monitoring:read',
};

@ApiTags('Realtime Events')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@ApiForbiddenResponse({
  description: 'Caller lacks permission for one or more requested topics.',
})
@Controller('events')
export class RealtimeController {
  constructor(
    private readonly realtimeBus: RealtimeEventBusService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  @Sse('stream')
  @Header('Content-Type', 'text/event-stream; charset=utf-8')
  @Header('Cache-Control', 'no-cache, no-transform')
  @Header('X-Accel-Buffering', 'no')
  @RawResponse()
  @AuthenticatedOnly()
  @ApiOperation({
    summary:
      'Subscribe to unified multi-replica SSE event stream filtered by topics',
  })
  @ApiQuery({
    name: 'topics',
    required: false,
    description:
      'Comma-separated list of topics: incidents, fleet.agents, fleet.deployments, fleet.operations, maintenance, notifications. Defaults to incidents.',
    type: String,
  })
  @ApiQuery({
    name: 'last_event_id',
    required: false,
    description:
      'Optional fallback replay cursor when Last-Event-ID header is omitted.',
    type: String,
  })
  stream(
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Query() query: RealtimeStreamQueryDto,
    @Headers('last-event-id') lastEventIdHeader?: string,
  ): Observable<MessageEvent> {
    const requested = parseTopics(query.topics);
    const effective = new Set<string>(principal.effectivePermissions);
    for (const topic of requested) {
      const requiredPermission = TOPIC_PERMISSION_MAP[topic];
      if (!effective.has(requiredPermission)) {
        throw new ForbiddenException(
          `Missing permission "${requiredPermission}" for realtime topic "${topic}"`,
        );
      }
    }
    const lastEventId =
      lastEventIdHeader?.trim() || query.last_event_id?.trim();
    return this.realtimeBus.stream({
      topics: requested,
      lastEventId: lastEventId || undefined,
      onConnect: () => {
        for (const topic of requested) {
          this.metrics?.incrementRealtimeClients(topic);
        }
      },
      onDisconnect: () => {
        for (const topic of requested) {
          this.metrics?.decrementRealtimeClients(topic);
        }
      },
    });
  }
}

export function parseTopics(raw?: string): RealtimeTopic[] {
  const input = raw?.trim();
  if (!input) {
    return ['incidents'];
  }
  const parts = input
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new BadRequestException('At least one realtime topic is required');
  }
  const topics: RealtimeTopic[] = [];
  for (const part of parts) {
    if (!isRealtimeTopic(part)) {
      throw new BadRequestException(`Unsupported realtime topic "${part}"`);
    }
    if (!topics.includes(part)) {
      topics.push(part);
    }
  }
  return topics;
}

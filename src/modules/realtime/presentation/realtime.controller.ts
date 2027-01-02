import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Optional,
  Query,
  Req,
  Res,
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
import type { Request, Response } from 'express';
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

/**
 * Formats an SSE frame according to the W3C EventSource spec while omitting
 * `id:` when the event carries no sequence ID (e.g., keepalive `heartbeat`
 * frames), preventing auto-incremented NestJS IDs from overwriting JetStream
 * `Last-Event-ID` cursors.
 */
export function formatSseFrame(message: MessageEvent): string {
  const sanitize = (val: unknown): string => String(val).replace(/[\r\n]/g, '');
  let frame = '';
  if (message.type) {
    frame += `event: ${sanitize(message.type)}\n`;
  }
  if (
    message.id !== undefined &&
    message.id !== null &&
    String(message.id).length > 0
  ) {
    frame += `id: ${sanitize(message.id)}\n`;
  }
  if (message.retry !== undefined && message.retry !== null) {
    frame += `retry: ${sanitize(message.retry)}\n`;
  }
  if (message.data !== undefined) {
    const raw =
      typeof message.data === 'string'
        ? message.data
        : JSON.stringify(message.data);
    for (const line of raw.split(/\r\n|\r|\n/)) {
      frame += `data: ${line}\n`;
    }
  }
  return `${frame}\n`;
}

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

  @Get('stream')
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
    @Req() req: Request,
    @Res() res: Response,
    @Headers('last-event-id') lastEventIdHeader?: string,
  ): void {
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

    req.socket?.setKeepAlive?.(true);
    req.socket?.setNoDelay?.(true);
    req.socket?.setTimeout?.(0);

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader(
      'Cache-Control',
      'private, no-cache, no-store, must-revalidate, max-age=0, no-transform',
    );
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const stream$ = this.realtimeBus.stream({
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

    let closed = false;
    const subscription = stream$.subscribe({
      next: (event) => {
        if (closed || res.writableEnded) {
          return;
        }
        res.write(formatSseFrame(event));
      },
      error: () => {
        if (closed) {
          return;
        }
        closed = true;
        if (!res.writableEnded) {
          res.end();
        }
      },
      complete: () => {
        if (closed) {
          return;
        }
        closed = true;
        if (!res.writableEnded) {
          res.end();
        }
      },
    });

    const cleanup = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      subscription.unsubscribe();
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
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

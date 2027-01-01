import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  type MessageEvent,
  NotFoundException,
  Param,
  Post,
  Req,
  Sse,
  UseGuards,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Observable } from 'rxjs';
import {
  CurrentHumanPrincipal,
  RequirePermissions,
  type AuthenticatedHumanContext,
} from '@modules/iam';
import { PublicRoute, RawResponse } from '@platform/http/api';
import {
  AiChatForbiddenError,
  AiChatNotFoundError,
  AiChatService,
} from '../application/ai-chat.service';
import type {
  AiChatRunRecord,
  AiChatSessionRecord,
} from '../application/ai-chat-store.port';
import {
  AiChatRunParamsDto,
  aiChatRunParamsSchema,
  AiChatSessionParamsDto,
  aiChatSessionParamsSchema,
  IngestAiChatEventDto,
  ingestAiChatEventSchema,
  SubmitAiChatDto,
  submitAiChatSchema,
} from './ai-chat.schemas';
import { parseIncidentRequest } from './incidents.schemas';
import { SreAgentTokenGuard } from './sre-agent-token.guard';

interface RequestWithCorrelation {
  readonly id?: string;
  readonly requestId?: string;
}

@ApiTags('AI Chat')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@Controller('ai')
export class AiChatController {
  constructor(private readonly aiChat: AiChatService) {}

  @Post('chat')
  @RequirePermissions('incident:read')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Submit an async read-only SRE AI chat prompt (Option 3)',
  })
  @ApiAcceptedResponse({ description: 'Chat run queued.' })
  @ApiForbiddenResponse({ description: 'Session belongs to another user.' })
  @ApiNotFoundResponse({ description: 'Session was not found.' })
  async submitChat(
    @Body() rawBody: SubmitAiChatDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: RequestWithCorrelation,
  ) {
    const body = parseIncidentRequest(
      submitAiChatSchema,
      rawBody,
      'Invalid AI chat payload',
    );
    const requestId =
      request.requestId ??
      (typeof request.id === 'string' ? request.id : undefined);
    try {
      return await this.aiChat.submitChat({
        ownerId: principal.userId,
        ownerRole: principal.role,
        allowedPermissions: [...principal.effectivePermissions],
        sessionId: body.session_id,
        message: body.message,
        contextHints: body.context_hints,
        requestId,
      });
    } catch (error) {
      throw mapAiChatError(error);
    }
  }

  @Get('sessions')
  @RequirePermissions('incident:read')
  @ApiOperation({ summary: 'List AI chat sessions owned by the caller' })
  @ApiOkResponse({ description: 'Owner-scoped AI chat sessions.' })
  async listSessions(
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
  ) {
    const sessions = await this.aiChat.listSessions(principal.userId);
    return {
      items: sessions.map(serializeSession),
    };
  }

  @Sse('sessions/:session_id/stream')
  @Header('Content-Type', 'text/event-stream; charset=utf-8')
  @Header('Cache-Control', 'no-cache, no-transform')
  @Header('X-Accel-Buffering', 'no')
  @RawResponse()
  @RequirePermissions('incident:read')
  @ApiOperation({
    summary: 'Owner-scoped SSE stream for AI chat session progress events',
  })
  @ApiHeader({ name: 'Last-Event-ID', required: false })
  @ApiForbiddenResponse({ description: 'Session belongs to another user.' })
  @ApiNotFoundResponse({ description: 'Session was not found.' })
  async streamSession(
    @Param() rawParams: AiChatSessionParamsDto,
    @Headers('last-event-id') lastEventId: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
  ): Promise<Observable<MessageEvent>> {
    const params = parseIncidentRequest(
      aiChatSessionParamsSchema,
      rawParams,
      'Invalid session_id parameter',
    );
    try {
      return await this.aiChat.streamSession(
        params.session_id,
        principal.userId,
        lastEventId,
      );
    } catch (error) {
      throw mapAiChatError(error);
    }
  }

  @Get('runs/:run_id')
  @RequirePermissions('incident:read')
  @ApiOperation({ summary: 'Get an owner-scoped AI chat run result' })
  @ApiOkResponse({ description: 'AI chat run detail.' })
  @ApiForbiddenResponse({ description: 'Run belongs to another user.' })
  @ApiNotFoundResponse({ description: 'Run was not found.' })
  async getRun(
    @Param() rawParams: AiChatRunParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
  ) {
    const params = parseIncidentRequest(
      aiChatRunParamsSchema,
      rawParams,
      'Invalid run_id parameter',
    );
    try {
      const run = await this.aiChat.getRun(params.run_id, principal.userId);
      return serializeRun(run);
    } catch (error) {
      throw mapAiChatError(error);
    }
  }

  @Post('runs/:run_id/events')
  @PublicRoute()
  @UseGuards(SreAgentTokenGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Internal callback for sre-agent to emit chat run events',
  })
  @ApiOkResponse({ description: 'Event recorded and emitted to session SSE.' })
  @ApiNotFoundResponse({ description: 'Run was not found.' })
  async ingestEvent(
    @Param() rawParams: AiChatRunParamsDto,
    @Body() rawBody: IngestAiChatEventDto,
  ) {
    const params = parseIncidentRequest(
      aiChatRunParamsSchema,
      rawParams,
      'Invalid run_id parameter',
    );
    const body = parseIncidentRequest(
      ingestAiChatEventSchema,
      rawBody,
      'Invalid AI chat event payload',
    );
    try {
      return await this.aiChat.ingestRunEvent(params.run_id, body);
    } catch (error) {
      throw mapAiChatError(error);
    }
  }
}

function mapAiChatError(error: unknown): unknown {
  if (error instanceof AiChatNotFoundError) {
    return new NotFoundException({ message: error.message });
  }
  if (error instanceof AiChatForbiddenError) {
    return new ForbiddenException({ message: error.message });
  }
  return error;
}

function serializeSession(session: AiChatSessionRecord) {
  return {
    session_id: session.sessionId,
    owner_id: session.ownerId,
    title: session.title,
    last_run_id: session.lastRunId,
    created_at: session.createdAt.toISOString(),
    updated_at: session.updatedAt.toISOString(),
  };
}

function serializeRun(run: AiChatRunRecord) {
  return {
    run_id: run.runId,
    session_id: run.sessionId,
    status: run.status,
    message: run.message,
    answer: run.answer,
    detected_intent: run.detectedIntent,
    response_payload: run.responsePayload,
    error: run.error,
    events: run.events.map((e) => ({
      seq: e.seq,
      event: e.event,
      summary: e.summary,
      payload: e.payload,
      timestamp: e.timestamp,
    })),
    created_at: run.createdAt.toISOString(),
    updated_at: run.updatedAt.toISOString(),
  };
}

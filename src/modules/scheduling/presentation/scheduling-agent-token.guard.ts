import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

/** Validates bearer service token for Scheduling Agent callbacks (fail closed). */
@Injectable()
export class SchedulingAgentTokenGuard implements CanActivate {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const primary = this.config.get<string>('SCHEDULING_AGENT_TOKEN')?.trim();
    const fallback = this.config
      .get<string>('MONITORING_SRE_AGENT_TOKEN')
      ?.trim();
    const expectedToken = primary && primary.length > 0 ? primary : fallback;
    if (!expectedToken) {
      throw new UnauthorizedException(
        'Scheduling Agent service token is invalid or not configured',
      );
    }

    const request = context.switchToHttp().getRequest<Request>();
    const providedToken = extractBearerToken(request.headers.authorization);
    if (!providedToken) {
      throw new UnauthorizedException('Bearer service token is required');
    }

    const expectedBuf = Buffer.from(expectedToken, 'utf8');
    const providedBuf = Buffer.from(providedToken, 'utf8');
    if (
      expectedBuf.length !== providedBuf.length ||
      !timingSafeEqual(expectedBuf, providedBuf)
    ) {
      throw new UnauthorizedException(
        'Scheduling Agent service token is invalid',
      );
    }

    return true;
  }
}

function extractBearerToken(
  header: string | string[] | undefined,
): string | null {
  if (typeof header !== 'string') {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

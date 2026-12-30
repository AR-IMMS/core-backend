import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  SECRET_PROVIDER_PORT,
  type SecretProviderPort,
} from '@platform/secrets';
import { timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

/** Validates bearer webhook token for Grafana Unified Alerting using timing-safe comparison. */
@Injectable()
export class GrafanaWebhookGuard implements CanActivate {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Optional()
    @Inject(SECRET_PROVIDER_PORT)
    private readonly secrets?: SecretProviderPort,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const expectedToken =
      this.secrets?.getSecret('MONITORING_GRAFANA_WEBHOOK_TOKEN') ??
      this.config.get<string>('MONITORING_GRAFANA_WEBHOOK_TOKEN');
    if (!expectedToken || expectedToken.trim().length === 0) {
      throw new UnauthorizedException(
        'Grafana webhook token is invalid or not configured',
      );
    }

    const request = context.switchToHttp().getRequest<Request>();
    const header = request.headers.authorization;
    const providedToken = extractBearerToken(header);
    if (!providedToken) {
      throw new UnauthorizedException('Bearer webhook token is required');
    }

    const expectedBuf = Buffer.from(expectedToken, 'utf8');
    const providedBuf = Buffer.from(providedToken, 'utf8');
    if (
      expectedBuf.length !== providedBuf.length ||
      !timingSafeEqual(expectedBuf, providedBuf)
    ) {
      throw new UnauthorizedException('Grafana webhook token is invalid');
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

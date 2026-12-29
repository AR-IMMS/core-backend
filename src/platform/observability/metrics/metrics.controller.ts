import { timingSafeEqual } from 'node:crypto';
import {
  Controller,
  Get,
  Headers,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { PublicRoute, RawResponse } from '@platform/http/api';
import { MetricsService } from './metrics.service';

@ApiExcludeController()
@PublicRoute()
@RawResponse()
@Controller('metrics')
export class MetricsController {
  constructor(
    private readonly metrics: MetricsService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  async getMetrics(
    @Headers('authorization') authorization: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    const expectedToken = this.config
      .get<string>('METRICS_SCRAPE_TOKEN')
      ?.trim();
    if (expectedToken) {
      const provided = extractBearerToken(authorization);
      if (!provided || !safeEquals(provided, expectedToken)) {
        throw new UnauthorizedException('Invalid metrics scrape token');
      }
    }
    response.setHeader('Content-Type', this.metrics.registry.contentType);
    response.setHeader('Cache-Control', 'no-store');
    return this.metrics.renderPrometheus();
  }
}

function extractBearerToken(header?: string): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
}

function safeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

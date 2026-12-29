import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { MetricsService } from './metrics.service';

@Injectable()
export class MetricsMiddleware implements NestMiddleware {
  constructor(private readonly metrics: MetricsService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    if (req.path === '/metrics' || req.originalUrl.startsWith('/metrics')) {
      next();
      return;
    }
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const elapsedSeconds = Number(process.hrtime.bigint() - start) / 1e9;
      const routeObj = req.route as { path?: string } | undefined;
      const route =
        typeof routeObj?.path === 'string'
          ? `${req.baseUrl}${routeObj.path}`
          : normalizeFallbackPath(req.path);
      this.metrics.observeHttpRequest(
        req.method,
        route,
        res.statusCode,
        elapsedSeconds,
      );
    });
    next();
  }
}

function normalizeFallbackPath(rawPath: string): string {
  return rawPath
    .replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      ':uuid',
    )
    .replace(/\/\d+(?=\/|$)/g, '/:id');
}

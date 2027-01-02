import type { INestApplication } from '@nestjs/common';

export function enableCoreCors(
  app: INestApplication,
  browserOrigins: string[],
): void {
  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (error: Error | null, allow?: boolean) => void,
    ) => {
      callback(null, origin !== undefined && browserOrigins.includes(origin));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-CSRF-Token',
      'X-Evidence-Grant',
      'Traceparent',
      'X-Request-Id',
      'If-Match',
      'If-Match-Source',
      'Idempotency-Key',
      'Last-Event-ID',
      'Cache-Control',
    ],
    exposedHeaders: ['ETag', 'ETag-Source'],
  });
}

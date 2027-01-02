import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

import { enableCoreCors } from '../cors';

describe('Core CORS preflight', () => {
  test('allows Asset & Topology, Ticket, and observability headers and exposes layout ETags', async () => {
    const moduleRef = await Test.createTestingModule({}).compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>();
    enableCoreCors(app, ['http://localhost:3000']);
    await app.init();

    try {
      const response = await request(app.getHttpServer())
        .options('/api/v1/tickets/4/evidence/uploads')
        .set('Origin', 'http://localhost:3000')
        .set('Access-Control-Request-Method', 'PUT')
        .set(
          'Access-Control-Request-Headers',
          'content-type,if-match,if-match-source,idempotency-key,x-evidence-grant,traceparent,x-request-id,last-event-id,cache-control',
        );

      expect(response.status).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe(
        'http://localhost:3000',
      );
      const allowedHeaders =
        response.headers['access-control-allow-headers'].toLowerCase();
      expect(allowedHeaders).toContain('traceparent');
      expect(allowedHeaders).toContain('x-request-id');
      expect(allowedHeaders).toContain('if-match');
      expect(allowedHeaders).toContain('if-match-source');
      expect(allowedHeaders).toContain('idempotency-key');
      expect(allowedHeaders).toContain('x-evidence-grant');
      expect(allowedHeaders).toContain('last-event-id');
      expect(allowedHeaders).toContain('cache-control');
      expect(response.headers['access-control-expose-headers']).toContain(
        'ETag',
      );
      expect(response.headers['access-control-expose-headers']).toContain(
        'ETag-Source',
      );
    } finally {
      await app.close();
    }
  });
});

import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

import { enableCoreCors } from '../cors';

describe('Core CORS preflight', () => {
  test('allows observability and Ticket headers for an allowed origin', async () => {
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
          'content-type,traceparent,x-request-id,idempotency-key,x-evidence-grant',
        );

      expect(response.status).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe(
        'http://localhost:3000',
      );
      const allowedHeaders =
        response.headers['access-control-allow-headers'].toLowerCase();
      expect(allowedHeaders).toContain('traceparent');
      expect(allowedHeaders).toContain('x-request-id');
      expect(allowedHeaders).toContain('idempotency-key');
      expect(allowedHeaders).toContain('x-evidence-grant');
    } finally {
      await app.close();
    }
  });
});

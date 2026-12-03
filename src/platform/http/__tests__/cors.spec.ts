import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

import { enableCoreCors } from '../cors';

describe('Core CORS preflight', () => {
  test('allows browser observability headers for an allowed origin', async () => {
    const moduleRef = await Test.createTestingModule({}).compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>();
    enableCoreCors(app, ['http://localhost:3000']);
    await app.init();

    try {
      const response = await request(app.getHttpServer())
        .options('/api/v1/auth/browser/login')
        .set('Origin', 'http://localhost:3000')
        .set('Access-Control-Request-Method', 'POST')
        .set(
          'Access-Control-Request-Headers',
          'content-type,traceparent,x-request-id',
        );

      expect(response.status).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe(
        'http://localhost:3000',
      );
      const allowedHeaders =
        response.headers['access-control-allow-headers'].toLowerCase();
      expect(allowedHeaders).toContain('traceparent');
      expect(allowedHeaders).toContain('x-request-id');
    } finally {
      await app.close();
    }
  });
});

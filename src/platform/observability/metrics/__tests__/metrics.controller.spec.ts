import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { MetricsController } from '../metrics.controller';
import { MetricsService } from '../metrics.service';

describe('MetricsController', () => {
  const makeConfig = (token?: string) =>
    ({
      get: (key: string) =>
        key === 'METRICS_SCRAPE_TOKEN' ? token : undefined,
    }) as unknown as ConfigService;

  const makeResponse = () => ({ setHeader: jest.fn() }) as unknown as Response;

  it('renders Prometheus text metrics when no scrape token is set', async () => {
    const service = new MetricsService();
    service.observeHttpRequest('GET', '/api/v1/incidents', 200, 0.05);
    const controller = new MetricsController(service, makeConfig(undefined));

    const body = await controller.getMetrics(undefined, makeResponse());
    expect(body).toContain('arimms_http_requests_total');
    expect(body).toContain('arimms_http_request_duration_seconds');
  });

  it('fails closed when METRICS_SCRAPE_TOKEN is set and token is missing or invalid', async () => {
    const controller = new MetricsController(
      new MetricsService(),
      makeConfig('secret-token'),
    );

    await expect(
      controller.getMetrics(undefined, makeResponse()),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      controller.getMetrics('Bearer wrong', makeResponse()),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const ok = await controller.getMetrics(
      'Bearer secret-token',
      makeResponse(),
    );
    expect(ok).toContain('arimms_http_requests_total');
  });
});

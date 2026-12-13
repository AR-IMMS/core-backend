import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { GrafanaWebhookGuard } from '../grafana-webhook.guard';

function mockContext(authorization?: string): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        headers: authorization === undefined ? {} : { authorization },
      }),
    }),
  } as unknown as ExecutionContext;
}

describe('GrafanaWebhookGuard', () => {
  it('fails closed when MONITORING_GRAFANA_WEBHOOK_TOKEN is unset', () => {
    const config = {
      get: jest.fn().mockReturnValue(undefined),
    } as unknown as ConfigService;
    const guard = new GrafanaWebhookGuard(config);

    expect(() => guard.canActivate(mockContext('Bearer anything'))).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects missing or mismatched bearer tokens', () => {
    const config = {
      get: jest.fn().mockReturnValue('super-secret-grafana-token-value'),
    } as unknown as ConfigService;
    const guard = new GrafanaWebhookGuard(config);

    expect(() => guard.canActivate(mockContext())).toThrow(
      UnauthorizedException,
    );
    expect(() => guard.canActivate(mockContext('Basic abc'))).toThrow(
      UnauthorizedException,
    );
    expect(() => guard.canActivate(mockContext('Bearer short'))).toThrow(
      UnauthorizedException,
    );
    expect(() =>
      guard.canActivate(mockContext('Bearer super-secret-grafana-token-wrong')),
    ).toThrow(UnauthorizedException);
  });

  it('allows requests with matching bearer token', () => {
    const config = {
      get: jest.fn().mockReturnValue('super-secret-grafana-token-value'),
    } as unknown as ConfigService;
    const guard = new GrafanaWebhookGuard(config);

    expect(
      guard.canActivate(mockContext('Bearer super-secret-grafana-token-value')),
    ).toBe(true);
  });
});

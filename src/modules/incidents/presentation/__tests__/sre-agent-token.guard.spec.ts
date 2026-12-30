import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { SreAgentTokenGuard } from '../sre-agent-token.guard';

function mockContext(authorization?: string): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        headers: authorization === undefined ? {} : { authorization },
      }),
    }),
  } as unknown as ExecutionContext;
}

describe('SreAgentTokenGuard', () => {
  it('fails closed when MONITORING_SRE_AGENT_TOKEN is unset', () => {
    const config = {
      get: jest.fn().mockReturnValue(undefined),
    } as unknown as ConfigService;
    const guard = new SreAgentTokenGuard(config);

    expect(() => guard.canActivate(mockContext('Bearer anything'))).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects missing or invalid bearer tokens', () => {
    const config = {
      get: jest.fn().mockReturnValue('sre-agent-service-token-secret-01'),
    } as unknown as ConfigService;
    const guard = new SreAgentTokenGuard(config);

    expect(() => guard.canActivate(mockContext())).toThrow(
      UnauthorizedException,
    );
    expect(() => guard.canActivate(mockContext('Bearer wrong-token'))).toThrow(
      UnauthorizedException,
    );
  });

  it('allows matching bearer token and trims configured secret whitespace', () => {
    const config = {
      get: jest.fn().mockReturnValue('  sre-agent-service-token-secret-01 \n'),
    } as unknown as ConfigService;
    const guard = new SreAgentTokenGuard(config);

    expect(
      guard.canActivate(
        mockContext('Bearer sre-agent-service-token-secret-01'),
      ),
    ).toBe(true);
  });
});

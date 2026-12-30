import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { SchedulingAgentTokenGuard } from '../scheduling-agent-token.guard';

function mockContext(authorization?: string): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        headers: authorization === undefined ? {} : { authorization },
      }),
    }),
  } as unknown as ExecutionContext;
}

describe('SchedulingAgentTokenGuard', () => {
  it('falls back to trimmed MONITORING_SRE_AGENT_TOKEN when primary is empty string', () => {
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'SCHEDULING_AGENT_TOKEN') return '   ';
        if (key === 'MONITORING_SRE_AGENT_TOKEN') return '  fallback-secret  ';
        return undefined;
      }),
    } as unknown as ConfigService;
    const guard = new SchedulingAgentTokenGuard(config);

    expect(guard.canActivate(mockContext('Bearer fallback-secret'))).toBe(true);
    expect(() => guard.canActivate(mockContext('Bearer wrong'))).toThrow(
      UnauthorizedException,
    );
  });

  it('prefers trimmed primary token and fails closed when both are blank', () => {
    const primaryConfig = {
      get: jest.fn((key: string) => {
        if (key === 'SCHEDULING_AGENT_TOKEN') return '  primary-secret  ';
        if (key === 'MONITORING_SRE_AGENT_TOKEN') return 'fallback-secret';
        return undefined;
      }),
    } as unknown as ConfigService;
    const primaryGuard = new SchedulingAgentTokenGuard(primaryConfig);
    expect(primaryGuard.canActivate(mockContext('Bearer primary-secret'))).toBe(
      true,
    );
    expect(() =>
      primaryGuard.canActivate(mockContext('Bearer fallback-secret')),
    ).toThrow(UnauthorizedException);

    const emptyConfig = {
      get: jest.fn().mockReturnValue('  '),
    } as unknown as ConfigService;
    const emptyGuard = new SchedulingAgentTokenGuard(emptyConfig);
    expect(() => emptyGuard.canActivate(mockContext('Bearer any'))).toThrow(
      UnauthorizedException,
    );
  });
});

import { Reflector } from '@nestjs/core';
import { PATH_METADATA } from '@nestjs/common/constants';
import { ServiceUnavailableException } from '@nestjs/common';
import { HTTP_ROUTE_POLICY_METADATA } from '@platform/http/api/http-route-policy';
import { FleetUnavailableError } from '../../../application/ports/fleet/fleet-errors';
import { FleetInstallationController } from '../fleet-management.controllers';

describe('FleetInstallationController', () => {
  it('declares static summary route before :agentId and requires fleet:read', () => {
    const prototype = FleetInstallationController.prototype;
    const methodNames = Object.getOwnPropertyNames(prototype);
    expect(methodNames.indexOf('summary')).toBeLessThan(
      methodNames.indexOf('get'),
    );

    const reflector = new Reflector();
    const summaryHandler = Object.getOwnPropertyDescriptor(prototype, 'summary')
      ?.value as (...args: never[]) => unknown;
    const getHandler = Object.getOwnPropertyDescriptor(prototype, 'get')
      ?.value as (...args: never[]) => unknown;
    expect(reflector.get(PATH_METADATA, summaryHandler)).toBe('summary');
    expect(reflector.get(PATH_METADATA, getHandler)).toBe(':agentId');
    expect(reflector.get(HTTP_ROUTE_POLICY_METADATA, summaryHandler)).toEqual({
      kind: 'permissions',
      permissions: ['fleet:read'],
    });
  });

  it('delegates summary to GetFleetInventorySummaryUseCase and maps FleetUnavailableError to 503', async () => {
    const execute = jest.fn().mockResolvedValueOnce({ total_agents: 1 });
    const controller = new FleetInstallationController(
      {} as never,
      { execute } as never,
    );
    const principal = { userId: 'user-1', role: 'OPERATOR' } as never;

    await expect(
      controller.summary(principal, { id: 'req-1' }),
    ).resolves.toEqual({ total_agents: 1 });

    execute.mockRejectedValueOnce(new FleetUnavailableError(false));
    await expect(
      controller.summary(principal, { id: 'req-2' }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

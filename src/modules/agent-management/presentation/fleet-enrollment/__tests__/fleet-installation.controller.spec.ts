import { Reflector } from '@nestjs/core';
import { HEADERS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ServiceUnavailableException } from '@nestjs/common';
import { HTTP_ROUTE_POLICY_METADATA } from '@platform/http/api/http-route-policy';
import { FleetUnavailableError } from '../../../application/ports/fleet/fleet-errors';
import {
  FleetBindingController,
  FleetInstallationController,
} from '../fleet-management.controllers';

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
    const listHandler = Object.getOwnPropertyDescriptor(prototype, 'list')
      ?.value as (...args: never[]) => unknown;
    expect(Reflect.getMetadata(HEADERS_METADATA, summaryHandler)).toEqual(
      expect.arrayContaining([{ name: 'Cache-Control', value: 'no-store' }]),
    );
    expect(Reflect.getMetadata(HEADERS_METADATA, listHandler)).toEqual(
      expect.arrayContaining([{ name: 'Cache-Control', value: 'no-store' }]),
    );
  });

  it('delegates summary to GetFleetInventorySummaryUseCase and maps FleetUnavailableError to 503', async () => {
    const sample = {
      generated_at: '2026-12-14T04:18:00.000Z',
      lifecycle: {
        total_agents: 1,
        active_nodes: 1,
        recently_enrolled_24h: 1,
        by_trust_status: { ACTIVE: 1, REVOKED: 0 },
      },
      connectivity: {
        by_status: { ONLINE: 1, OFFLINE: 0 },
        online_rate: 1,
        stale_24h: 0,
      },
      configuration: {
        by_state: { CONVERGED: 1, PENDING: 0, ERROR: 0, UNASSIGNED: 0 },
      },
    };
    const execute = jest.fn().mockResolvedValueOnce(sample);
    const controller = new FleetInstallationController(
      {} as never,
      { execute } as never,
    );
    const principal = { userId: 'user-1', role: 'OPERATOR' } as never;

    await expect(
      controller.summary(principal, { id: 'req-1' }),
    ).resolves.toEqual(sample);

    execute.mockRejectedValueOnce(new FleetUnavailableError(false));
    await expect(
      controller.summary(principal, { id: 'req-2' }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('requires fleet:rollout:execute permission on FleetBindingController.unlink', () => {
    const reflector = new Reflector();
    const unlinkHandler = Object.getOwnPropertyDescriptor(
      FleetBindingController.prototype,
      'unlink',
    )?.value as (...args: never[]) => unknown;
    expect(reflector.get(HTTP_ROUTE_POLICY_METADATA, unlinkHandler)).toEqual({
      kind: 'permissions',
      permissions: ['fleet:rollout:execute'],
    });
  });
});

import { BadRequestException, HttpException } from '@nestjs/common';
import type { Response } from 'express';
import { HTTP_ROUTE_POLICY_METADATA } from '@platform/http/api';
import { AuthRateLimitExceededError } from '../../application/auth.service';
import { InvalidSetupTokenError } from '../../application/user-setup.service';
import { AccountSetupController } from '../account-setup.controller';

describe('AccountSetupController', () => {
  test('redeems a valid request and sets no-store response headers', async () => {
    const setup = {
      checkSetupRateLimit: jest.fn().mockResolvedValue(undefined),
      completeSetup: jest.fn().mockResolvedValue(undefined),
    };
    const controller = new AccountSetupController(setup as never);
    const setHeader = jest.fn();

    await expect(
      controller.complete(
        {
          ip: '127.0.0.1',
          body: { token: 't'.repeat(32), new_password: 'long enough password' },
        },
        { setHeader } as unknown as Response,
      ),
    ).resolves.toEqual({ changed: true });
    expect(setup.checkSetupRateLimit).toHaveBeenCalledWith('127.0.0.1');
    expect(setup.completeSetup).toHaveBeenCalledWith({
      token: 't'.repeat(32),
      newPassword: 'long enough password',
    });
    expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  test('does not disclose setup token validity details', async () => {
    const setup = {
      checkSetupRateLimit: jest.fn(),
      completeSetup: jest.fn().mockRejectedValue(new InvalidSetupTokenError()),
    };
    const controller = new AccountSetupController(setup as never);

    await expect(
      controller.complete(
        {
          body: { token: 't'.repeat(32), new_password: 'long enough password' },
        },
        { setHeader: jest.fn() } as unknown as Response,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  test('maps rate limiting to 429 and sets Retry-After', async () => {
    const setup = {
      checkSetupRateLimit: jest
        .fn()
        .mockRejectedValue(new AuthRateLimitExceededError(21)),
      completeSetup: jest.fn(),
    };
    const controller = new AccountSetupController(setup as never);
    const setHeader = jest.fn();

    const result = await controller
      .complete(
        {
          ip: '127.0.0.1',
          body: { token: 't'.repeat(32), new_password: 'long enough password' },
        },
        { setHeader } as unknown as Response,
      )
      .catch((error: unknown) => error);
    expect(result).toBeInstanceOf(HttpException);
    expect((result as HttpException).getStatus()).toBe(429);
    expect(setHeader).toHaveBeenCalledWith('Retry-After', '21');
    expect(setup.completeSetup).not.toHaveBeenCalled();
  });

  test('is explicitly declared as public', () => {
    const handler: unknown = Object.getOwnPropertyDescriptor(
      AccountSetupController.prototype,
      'complete',
    )?.value;
    expect(typeof handler).toBe('function');
    if (typeof handler === 'function') {
      expect(Reflect.getMetadata(HTTP_ROUTE_POLICY_METADATA, handler)).toEqual({
        kind: 'public',
      });
    }
  });
});

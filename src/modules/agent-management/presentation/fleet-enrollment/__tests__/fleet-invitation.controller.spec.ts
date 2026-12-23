import {
  BadRequestException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import type { AuthenticatedHumanContext } from '@modules/iam';
import type { ServerResponse } from 'node:http';
import {
  HTTP_ROUTE_POLICY_METADATA,
  type HttpRoutePolicy,
} from '@platform/http/api';
import { FleetUnavailableError } from '../../../application/ports/fleet/fleet-errors';
import { CancelFleetInvitationUseCase } from '../../../application/enrollment/cancel-fleet-invitation.use-case';
import { RequestFleetInvitationUseCase } from '../../../application/enrollment/request-fleet-invitation.use-case';
import { FleetInvitationQueries } from '../../../application/queries/fleet-queries';
import {
  FleetInvitationController,
  nodeParamsSchema,
} from '../fleet-invitation.controller';

describe('FleetInvitationController', () => {
  const execute = jest.fn();
  const cancelExecute = jest.fn();
  const listExecute = jest.fn();
  const useCase = { execute } as unknown as RequestFleetInvitationUseCase;
  const cancelUseCase = {
    execute: cancelExecute,
  } as unknown as CancelFleetInvitationUseCase;
  const queries = { list: listExecute } as unknown as FleetInvitationQueries;
  const setHeader = jest.fn();
  const response = { setHeader } as unknown as ServerResponse;
  const principal = {
    userId: 'verified-user',
    role: 'IT_ADMIN',
  } as AuthenticatedHumanContext;
  let controller: FleetInvitationController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new FleetInvitationController(useCase, cancelUseCase, queries);
  });

  test('lists secret-free invitations with status=PENDING filter', async () => {
    listExecute.mockResolvedValue({
      items: [
        {
          invitation_id: 'inv-1',
          status: 'PENDING',
          expires_at: '2026-12-23T12:10:00.000Z',
          created_by: 'verified-user',
          node: { id: 'node-1', name: 'Server-01' },
        },
      ],
      nextCursor: 'inv-1',
    });

    const result = await controller.list(
      { limit: 20, status: 'PENDING' },
      principal,
      { id: 'req-list-1' },
    );
    expect(listExecute).toHaveBeenCalledWith(
      {
        cursor: undefined,
        limit: 20,
        nodeId: undefined,
        status: 'PENDING',
      },
      {
        actorId: 'verified-user',
        actorRole: 'IT_ADMIN',
        requestId: 'req-list-1',
      },
    );
    expect(result.items).toHaveLength(1);
    expect(result.pagination).toEqual({
      type: 'cursor',
      next_cursor: 'inv-1',
    });
  });

  test('uses the verified principal and request ID and prevents caching', async () => {
    execute.mockResolvedValue({
      invitationId: 'invite-1',
      nodeId: 'node-1',
      status: 'PENDING',
      expiresAt: new Date('2026-11-22T01:00:00Z'),
      invitationToken: 'one-time-secret',
    });

    const result = await controller.create(
      { node_id: 'node-1' },
      'client-idempotency-key',
      principal,
      { id: 'http-request-1' },
      response,
    );
    expect(result).toEqual({
      invitation_id: 'invite-1',
      node_id: 'node-1',
      status: 'PENDING',
      expires_at: '2026-11-22T01:00:00.000Z',
      invitation_token: 'one-time-secret',
    });
    expect(result).not.toHaveProperty('operation_id');
    expect(execute).toHaveBeenCalledWith({
      nodeId: 'node-1',
      idempotencyKey: 'client-idempotency-key',
      actor: { actorId: 'verified-user', requestId: 'http-request-1' },
    });
    expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  test('requires the Agent Management capability on create and cancel routes', () => {
    const createPolicy = Reflect.getMetadata(
      HTTP_ROUTE_POLICY_METADATA,
      getHandler(FleetInvitationController.prototype, 'create'),
    ) as HttpRoutePolicy;
    const cancelPolicy = Reflect.getMetadata(
      HTTP_ROUTE_POLICY_METADATA,
      getHandler(FleetInvitationController.prototype, 'cancel'),
    ) as HttpRoutePolicy;
    const cancelStatus = Reflect.getMetadata(
      HTTP_CODE_METADATA,
      getHandler(FleetInvitationController.prototype, 'cancel'),
    ) as number;

    expect(createPolicy).toEqual({
      kind: 'permissions',
      permissions: ['fleet:rollout:execute'],
    });
    expect(cancelPolicy).toEqual({
      kind: 'permissions',
      permissions: ['fleet:rollout:execute'],
    });
    expect(cancelStatus).toBe(HttpStatus.NO_CONTENT);
  });

  test('rejects a missing or malformed idempotency key before Fleet use', async () => {
    await expect(
      controller.create(
        { node_id: 'node-1' },
        'short',
        principal,
        { id: 'request-1' },
        response,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(execute).not.toHaveBeenCalled();
  });

  test('maps FleetUnavailableError to 503 and cancels invitations via DELETE 204', async () => {
    execute.mockRejectedValueOnce(new FleetUnavailableError(false));

    await expect(
      controller.create(
        { node_id: 'node-1' },
        'client-idempotency-key',
        principal,
        { id: 'request-1' },
        response,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    cancelExecute.mockResolvedValueOnce(undefined);
    await expect(
      controller.cancel({ invitationId: 'inv-1' }, principal, {
        id: 'req-cancel',
      }),
    ).resolves.toBeUndefined();
    expect(cancelExecute).toHaveBeenCalledWith({
      invitationId: 'inv-1',
      actor: { actorId: 'verified-user', requestId: 'req-cancel' },
    });
  });

  test('forwards canonical target_agent_id and validates request DTO strictly', async () => {
    const nodeId = '00000000-0000-4000-8000-000000000001';
    const targetAgentId = '11111111-aaaa-4111-8111-111111111111';
    execute.mockResolvedValue({
      invitationId: 'invite-targeted',
      nodeId,
      status: 'PENDING',
    });

    await controller.create(
      { node_id: nodeId, target_agent_id: targetAgentId },
      'client-idempotency-key',
      principal,
      { id: 'req-targeted' },
      response,
    );
    expect(execute).toHaveBeenCalledWith({
      nodeId,
      targetAgentId,
      idempotencyKey: 'client-idempotency-key',
      actor: { actorId: 'verified-user', requestId: 'req-targeted' },
    });

    expect(
      nodeParamsSchema.safeParse({
        node_id: nodeId,
        target_agent_id: targetAgentId,
      }).success,
    ).toBe(true);
    for (const badTarget of [
      '',
      ' ',
      ` ${targetAgentId} `,
      targetAgentId.toUpperCase(),
      'not-a-uuid',
      null,
    ]) {
      expect(
        nodeParamsSchema.safeParse({
          node_id: nodeId,
          target_agent_id: badTarget,
        }).success,
      ).toBe(false);
    }
  });
});

function getHandler(target: object, propertyKey: string): object {
  const value: unknown = Object.getOwnPropertyDescriptor(
    target,
    propertyKey,
  )?.value;
  if (typeof value !== 'function') throw new Error('Test handler is missing');
  return value;
}

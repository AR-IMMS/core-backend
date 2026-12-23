import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import type { AuthenticatedHumanContext } from '@modules/iam';
import type { ServerResponse } from 'node:http';
import {
  HTTP_ROUTE_POLICY_METADATA,
  type HttpRoutePolicy,
} from '@platform/http/api';
import {
  FleetConflictError,
  FleetUnavailableError,
} from '../../../application/ports/fleet/fleet-errors';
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

  test('maps ACTIVE_INVITATION_EXISTS conflict metadata and returns placeholder commands', async () => {
    const configValues: Record<string, string> = {
      FLEET_BOOTSTRAP_PUBLIC_ORIGIN: 'https://fleet.example.com:28081/',
      FLEET_BOOTSTRAP_CORE_ORIGIN: 'https://core.example.com/',
    };
    const mockConfig = {
      get: (key: string) => configValues[key],
    } as unknown as ConfigService;
    const ctrl = new FleetInvitationController(
      useCase,
      cancelUseCase,
      queries,
      mockConfig,
    );

    execute.mockRejectedValueOnce(
      new FleetConflictError(
        'ACTIVE_INVITATION_EXISTS',
        'An active pending invitation already exists for this node/agent.',
        undefined,
        undefined,
        {
          existing_invitation_id: 'inv_01JACTIVE',
          expires_at: '2026-12-23T11:30:00.000Z',
        },
      ),
    );
    try {
      await ctrl.create(
        { node_id: 'node-1' },
        'client-idempotency-key',
        principal,
        { id: 'req-conflict' },
        response,
      );
      throw new Error('expected ConflictException');
    } catch (error) {
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toEqual({
        code: 'ACTIVE_INVITATION_EXISTS',
        message:
          'An active pending invitation already exists for this node/agent.',
        existing_invitation_id: 'inv_01JACTIVE',
        expires_at: '2026-12-23T11:30:00.000Z',
      });
    }

    const rawSecret = 'super-secret-invitation-token-do-not-embed';
    execute.mockResolvedValueOnce({
      invitationId: 'invite-cmd',
      nodeId: 'node-1',
      status: 'PENDING',
      expiresAt: new Date('2026-12-23T11:30:00.000Z'),
      invitationToken: rawSecret,
    });
    const created = await ctrl.create(
      { node_id: 'node-1' },
      'client-idempotency-key',
      principal,
      { id: 'req-cmd' },
      response,
    );
    expect(created.commands).toEqual({
      install: {
        linux:
          'export AR_IMMS_FLEET_INVITATION_TOKEN="<INVITATION_TOKEN>"\ncurl -fsSL "https://core.example.com/api/v1/fleet/bootstrap/install.sh" | sudo -E bash',
        windows:
          '$env:AR_IMMS_FLEET_INVITATION_TOKEN = "<INVITATION_TOKEN>"\nirm "https://core.example.com/api/v1/fleet/bootstrap/install.ps1" | iex',
      },
      re_enroll: {
        linux:
          'export AR_IMMS_FLEET_INVITATION_TOKEN="<INVITATION_TOKEN>"\nsudo -E agentctl enroll --re-enroll --fleet-origin "https://fleet.example.com:28081" --provision-supervisor',
        windows:
          '$env:AR_IMMS_FLEET_INVITATION_TOKEN = "<INVITATION_TOKEN>"\nagentctl.exe enroll --re-enroll --fleet-origin "https://fleet.example.com:28081" --provision-supervisor',
        interactive: 'agentctl enroll',
      },
    });
    expect(JSON.stringify(created.commands)).not.toContain(rawSecret);

    // Falls back to forwarded request origin when FLEET_BOOTSTRAP_CORE_ORIGIN is unset.
    delete configValues['FLEET_BOOTSTRAP_CORE_ORIGIN'];
    execute.mockResolvedValueOnce({
      invitationId: 'invite-cmd-fwd',
      nodeId: 'node-1',
      status: 'PENDING',
      expiresAt: new Date('2026-12-23T11:30:00.000Z'),
      invitationToken: rawSecret,
    });
    const createdFwd = await ctrl.create(
      { node_id: 'node-1' },
      'client-idempotency-key',
      principal,
      {
        id: 'req-cmd-fwd',
        protocol: 'http',
        headers: {
          host: 'core-proxy.example.com',
          'x-forwarded-proto': 'https',
        },
      },
      response,
    );
    expect(createdFwd.commands?.install.linux).toContain(
      'https://core-proxy.example.com/api/v1/fleet/bootstrap/install.sh',
    );
  });

  test('forwards target_agent_id filter on list invitations', async () => {
    const targetAgentId = '11111111-aaaa-4111-8111-111111111111';
    listExecute.mockResolvedValueOnce({ items: [], nextCursor: null });
    await controller.list(
      { limit: 20, target_agent_id: targetAgentId },
      principal,
      { id: 'req-list-target' },
    );
    expect(listExecute).toHaveBeenCalledWith(
      {
        cursor: undefined,
        limit: 20,
        nodeId: undefined,
        status: undefined,
        targetAgentId,
      },
      {
        actorId: 'verified-user',
        actorRole: 'IT_ADMIN',
        requestId: 'req-list-target',
      },
    );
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

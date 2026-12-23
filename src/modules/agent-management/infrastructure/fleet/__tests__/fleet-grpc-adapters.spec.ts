import { Metadata, status, type ServiceError } from '@grpc/grpc-js';
import { Status as RpcStatus } from '@/generated-fleet/google/rpc/status';
import { ErrorInfo } from '@/generated-fleet/google/rpc/error_details';
import {
  ConfigState,
  ConnectivityStatus,
  EnrollmentOperationStatus,
  ManagedByStatus,
  TrustStatus,
} from '@/generated/arimms/fleet/v1/fleet';
import {
  FleetConflictError,
  FleetProtocolError,
  FleetUnavailableError,
} from '../../../application/ports/fleet/fleet-errors';
import {
  FleetGrpcClient,
  type FleetGrpcServiceStub,
} from '../fleet-grpc-client';
import { FleetInstallationGrpcAdapter } from '../fleet-installation.grpc-adapter';
import { FleetInvitationGrpcAdapter } from '../fleet-invitation.grpc-adapter';
import { FleetRevocationGrpcAdapter } from '../fleet-revocation.grpc-adapter';

const actor = { actorId: 'actor-1', requestId: 'req-1' };
const agentId = '11111111-1111-4111-8111-111111111111';
const enrollmentId = '22222222-2222-4222-8222-222222222222';

const unknownAbsentId = '33333333-3333-4333-8333-333333333333';
const unknownInvalidId = '44444444-4444-4444-8444-444444444444';

function makeServiceError(code: status, message = 'boom'): ServiceError {
  const error = new Error(message) as ServiceError;
  error.code = code;
  error.details = message;
  error.metadata = new Metadata();
  return error;
}

function makeStub(
  overrides: Partial<FleetGrpcServiceStub> = {},
): FleetGrpcServiceStub {
  const unsupported = () => {
    throw new Error('unexpected RPC invocation');
  };
  return {
    createInvitation: unsupported,
    cancelInvitation: unsupported,
    listInvitations: unsupported,
    getAgent: unsupported,
    listAgents: unsupported,
    getActiveAgentByNode: unsupported,
    revokeAgent: unsupported,
    close: jest.fn(),
    ...overrides,
  };
}

function makeClient(
  stub: FleetGrpcServiceStub,
  maxRetries = 1,
): FleetGrpcClient {
  return new FleetGrpcClient(
    {
      target: '127.0.0.1:18083',
      clientCertificate: 'cert',
      clientKey: 'key',
      timeoutMs: 5_000,
      maxRetries,
      maxRetryDelayMs: 50,
    },
    stub,
    () => Promise.resolve(),
  );
}

describe('Fleet gRPC adapters', () => {
  test('maps invitation create and cancel without operationId', async () => {
    const expiresAt = new Date('2026-12-08T00:00:00.000Z');
    const stub = makeStub({
      createInvitation: (req, _md, _opts, cb) => {
        expect(req.nodeId).toBe('node-1');
        expect(req.idempotencyKey).toBe('idem-1');
        expect(req.targetAgentId).toBe(agentId);
        cb(null, {
          invitationId: 'inv-1',
          nodeId: 'node-1',
          status: EnrollmentOperationStatus.ENROLLMENT_OPERATION_STATUS_PENDING,
          expiresAt,
          invitationToken: 'token-secret',
        });
        return {} as never;
      },
      cancelInvitation: (req, _md, _opts, cb) => {
        expect(req.invitationId).toBe('inv-1');
        cb(null, {});
        return {} as never;
      },
    });
    const adapter = new FleetInvitationGrpcAdapter(makeClient(stub));

    const created = await adapter.create({
      nodeId: 'node-1',
      idempotencyKey: 'idem-1',
      requestedTtlSeconds: 600,
      targetAgentId: agentId,
      actor,
    });
    expect(created).toEqual({
      invitationId: 'inv-1',
      nodeId: 'node-1',
      status: 'PENDING',
      expiresAt,
      invitationToken: 'token-secret',
    });

    await adapter.cancel({
      invitationId: 'inv-1',
      actor,
    });
  });

  test('maps getAgent including TRUST_STATUS_UNKNOWN absent fields, getActiveAgentByNode, and listAgents', async () => {
    const stub = makeStub({
      getAgent: (req, _md, _opts, cb) => {
        if (req.agentId === unknownAbsentId) {
          cb(null, {
            agent: {
              agentId: unknownAbsentId,
              trustStatus: TrustStatus.TRUST_STATUS_UNKNOWN,
            },
          });
          return {} as never;
        }
        if (req.agentId === unknownInvalidId) {
          cb(null, {
            agent: {
              agentId: unknownInvalidId,
              enrollmentId,
              trustStatus: TrustStatus.TRUST_STATUS_UNKNOWN,
            },
          });
          return {} as never;
        }
        cb(makeServiceError(status.NOT_FOUND, 'not found'), {});
        return {} as never;
      },
      getActiveAgentByNode: (_req, _md, _opts, cb) => {
        cb(null, {
          agent: {
            agentId,
            nodeId: 'node-1',
            enrollmentId,
            trustStatus: TrustStatus.TRUST_STATUS_ACTIVE,
          },
        });
        return {} as never;
      },
      listAgents: (req, _md, _opts, cb) => {
        expect(req.limit).toBe(10);
        expect(req.trustStatus).toBe(TrustStatus.TRUST_STATUS_ACTIVE);
        cb(null, {
          items: [
            {
              agentId,
              nodeId: 'node-1',
              enrollmentId,
              trustStatus: TrustStatus.TRUST_STATUS_ACTIVE,
            },
          ],
          nextCursor: agentId,
        });
        return {} as never;
      },
    });
    const adapter = new FleetInstallationGrpcAdapter(makeClient(stub));

    const defaultEnriched = {
      connectivity: 'OFFLINE',
      lastSeenAt: null,
      configState: 'UNASSIGNED',
      managedBy: null,
      os: null,
      osVersion: null,
      env: null,
      hostname: null,
      primaryIp: null,
      collectorVersion: null,
      startedAt: null,
      policy: null,
    };

    await expect(
      adapter.findById({ installationId: unknownAbsentId, actor }),
    ).resolves.toEqual({
      installationId: unknownAbsentId,
      nodeId: null,
      status: 'UNKNOWN',
      ...defaultEnriched,
    });

    await expect(
      adapter.findById({ installationId: unknownInvalidId, actor }),
    ).rejects.toBeInstanceOf(FleetProtocolError);

    await expect(
      adapter.findById({ installationId: agentId, actor }),
    ).resolves.toBeNull();

    await expect(
      adapter.findActiveByNode({ nodeId: 'node-1', actor }),
    ).resolves.toEqual({
      installationId: agentId,
      nodeId: 'node-1',
      status: 'ACTIVE',
      fleetBindingId: enrollmentId,
      ...defaultEnriched,
    });

    await expect(
      adapter.list({ limit: 10, status: 'ACTIVE' }, actor),
    ).resolves.toEqual({
      items: [
        {
          installationId: agentId,
          nodeId: 'node-1',
          status: 'ACTIVE',
          fleetBindingId: enrollmentId,
          ...defaultEnriched,
        },
      ],
      nextCursor: agentId,
    });
  });

  test('maps revokeAgent for both enrolled agent and pending-only node', async () => {
    const calls: Array<{
      agentId: string;
      enrollmentId: string;
      nodeId: string;
      reason: string;
    }> = [];
    const stub = makeStub({
      revokeAgent: (req, _md, _opts, cb) => {
        calls.push({
          agentId: req.agentId,
          enrollmentId: req.enrollmentId,
          nodeId: req.nodeId,
          reason: req.reason,
        });
        cb(null, {});
        return {} as never;
      },
    });
    const adapter = new FleetRevocationGrpcAdapter(makeClient(stub));

    await adapter.revokeAgent({
      agentId,
      enrollmentId,
      nodeId: 'node-1',
      reason: 'MANUAL_UNLINK',
      actor,
    });
    await adapter.revokeAgent({
      nodeId: 'node-pending',
      reason: 'ASSET_RETIRED',
      actor,
    });

    expect(calls).toEqual([
      {
        agentId,
        enrollmentId,
        nodeId: 'node-1',
        reason: 'MANUAL_UNLINK',
      },
      {
        agentId: '',
        enrollmentId: '',
        nodeId: 'node-pending',
        reason: 'ASSET_RETIRED',
      },
    ]);
  });

  test('maps gRPC errors, does not retry PERMISSION_DENIED/UNAUTHENTICATED, and retries bounded UNAVAILABLE', async () => {
    const conflictStub = makeStub({
      createInvitation: (_req, _md, _opts, cb) => {
        cb(
          makeServiceError(status.FAILED_PRECONDITION, 'conflict'),
          {} as never,
        );
        return {} as never;
      },
    });
    await expect(
      new FleetInvitationGrpcAdapter(makeClient(conflictStub)).create({
        nodeId: 'node-1',
        idempotencyKey: 'idem-1',
        requestedTtlSeconds: 600,
        actor,
      }),
    ).rejects.toBeInstanceOf(FleetConflictError);

    const invalidStub = makeStub({
      cancelInvitation: (_req, _md, _opts, cb) => {
        cb(makeServiceError(status.INVALID_ARGUMENT, 'bad request'), {});
        return {} as never;
      },
    });
    await expect(
      new FleetInvitationGrpcAdapter(makeClient(invalidStub)).cancel({
        invitationId: 'inv-1',
        actor,
      }),
    ).rejects.toBeInstanceOf(FleetProtocolError);

    let deniedCalls = 0;
    const deniedStub = makeStub({
      getAgent: (_req, _md, _opts, cb) => {
        deniedCalls += 1;
        cb(makeServiceError(status.PERMISSION_DENIED, 'wrong cn'), {});
        return {} as never;
      },
    });
    await expect(
      new FleetInstallationGrpcAdapter(makeClient(deniedStub, 2)).findById({
        installationId: agentId,
        actor,
      }),
    ).rejects.toBeInstanceOf(FleetUnavailableError);
    expect(deniedCalls).toBe(1);

    let unauthCalls = 0;
    const unauthStub = makeStub({
      getAgent: (_req, _md, _opts, cb) => {
        unauthCalls += 1;
        cb(makeServiceError(status.UNAUTHENTICATED, 'missing cert'), {});
        return {} as never;
      },
    });
    await expect(
      new FleetInstallationGrpcAdapter(makeClient(unauthStub, 2)).findById({
        installationId: agentId,
        actor,
      }),
    ).rejects.toBeInstanceOf(FleetUnavailableError);
    expect(unauthCalls).toBe(1);

    let unavailableCalls = 0;
    const retryStub = makeStub({
      getAgent: (_req, _md, _opts, cb) => {
        unavailableCalls += 1;
        if (unavailableCalls === 1) {
          cb(makeServiceError(status.UNAVAILABLE, 'transient'), {});
          return {} as never;
        }
        cb(null, {
          agent: {
            agentId,
            nodeId: 'node-1',
            enrollmentId,
            trustStatus: TrustStatus.TRUST_STATUS_ACTIVE,
          },
        });
        return {} as never;
      },
    });
    await expect(
      new FleetInstallationGrpcAdapter(makeClient(retryStub, 2)).findById({
        installationId: agentId,
        actor,
      }),
    ).resolves.toMatchObject({
      installationId: agentId,
      nodeId: 'node-1',
      status: 'ACTIVE',
      fleetBindingId: enrollmentId,
    });
    expect(unavailableCalls).toBe(2);
  });

  test('forwards agent inventory filters and maps enriched AgentView fields', async () => {
    let capturedReq: Record<string, unknown> | undefined;
    const lastSeenAt = new Date('2026-12-23T12:15:30.000Z');
    const startedAt = new Date('2026-12-22T06:00:00.000Z');
    const stub = makeStub({
      listAgents: (req, _md, _opts, cb) => {
        capturedReq = req as unknown as Record<string, unknown>;
        cb(null, {
          items: [
            {
              agentId,
              nodeId: 'node-1',
              enrollmentId,
              trustStatus: TrustStatus.TRUST_STATUS_ACTIVE,
              connectivity: ConnectivityStatus.CONNECTIVITY_STATUS_ONLINE,
              lastSeenAt,
              configState: ConfigState.CONFIG_STATE_CONVERGED,
              os: 'linux',
              osVersion: 'Ubuntu 22.04 LTS',
              env: 'prod',
              hostname: 'edge-01',
              primaryIp: '10.0.0.10',
              collectorVersion: '0.4.0',
              startedAt,
              managedBy: ManagedByStatus.MANAGED_BY_STATUS_POLICY,
              policy: { id: 'pol-1', name: 'Linux-Web' },
            },
          ],
        });
        return {} as never;
      },
    });
    const page = await new FleetInstallationGrpcAdapter(makeClient(stub)).list(
      {
        limit: 20,
        search: 'edge-01',
        connectivity: 'ONLINE',
        configState: 'CONVERGED',
        os: 'linux',
        env: 'prod',
        managedBy: 'POLICY',
        searchNodeIds: ['node-1'],
      },
      actor,
    );
    expect(capturedReq).toMatchObject({
      limit: 20,
      search: 'edge-01',
      connectivity: ConnectivityStatus.CONNECTIVITY_STATUS_ONLINE,
      configState: ConfigState.CONFIG_STATE_CONVERGED,
      os: 'linux',
      env: 'prod',
      managedBy: ManagedByStatus.MANAGED_BY_STATUS_POLICY,
      searchNodeIds: ['node-1'],
    });
    expect(page.items).toEqual([
      {
        installationId: agentId,
        nodeId: 'node-1',
        status: 'ACTIVE',
        fleetBindingId: enrollmentId,
        connectivity: 'ONLINE',
        lastSeenAt: lastSeenAt.toISOString(),
        configState: 'CONVERGED',
        os: 'linux',
        osVersion: 'Ubuntu 22.04 LTS',
        env: 'prod',
        hostname: 'edge-01',
        primaryIp: '10.0.0.10',
        collectorVersion: '0.4.0',
        startedAt: startedAt.toISOString(),
        managedBy: 'POLICY',
        policy: { id: 'pol-1', name: 'Linux-Web' },
      },
    ]);
  });

  test('lists secret-free invitations and maps REDEEMED to EXCHANGED', async () => {
    let capturedReq: Record<string, unknown> | undefined;
    const expiresAt = new Date('2026-12-23T12:10:00.000Z');
    const createdAt = new Date('2026-12-23T12:00:00.000Z');
    const stub = makeStub({
      listInvitations: (req, _md, _opts, cb) => {
        capturedReq = req as unknown as Record<string, unknown>;
        cb(null, {
          items: [
            {
              invitationId: 'inv-1',
              nodeId: 'node-1',
              status:
                EnrollmentOperationStatus.ENROLLMENT_OPERATION_STATUS_PENDING,
              expiresAt,
              createdBy: 'actor-1',
              createdAt,
            },
          ],
          nextCursor: 'inv-1',
        });
        return {} as never;
      },
    });
    const page = await new FleetInvitationGrpcAdapter(makeClient(stub)).list(
      {
        limit: 10,
        status: 'REDEEMED',
        nodeId: 'node-1',
        targetAgentId: agentId,
      },
      actor,
    );
    expect(capturedReq).toMatchObject({
      limit: 10,
      status: EnrollmentOperationStatus.ENROLLMENT_OPERATION_STATUS_EXCHANGED,
      nodeId: 'node-1',
      targetAgentId: agentId,
    });
    expect(page).toEqual({
      items: [
        {
          invitationId: 'inv-1',
          nodeId: 'node-1',
          status: 'PENDING',
          expiresAt: expiresAt.toISOString(),
          createdBy: 'actor-1',
          createdAt: createdAt.toISOString(),
        },
      ],
      nextCursor: 'inv-1',
    });
  });

  test('decodes ACTIVE_INVITATION_EXISTS ErrorInfo metadata on createInvitation FAILED_PRECONDITION', async () => {
    const errInfoBytes = ErrorInfo.encode({
      reason: 'ACTIVE_INVITATION_EXISTS',
      domain: 'fleet.arimms.internal',
      metadata: {
        existing_invitation_id: 'inv_01JACTIVE',
        expires_at: '2026-12-23T11:30:00.000Z',
      },
    }).finish();
    const rpcStatusBytes = RpcStatus.encode({
      code: status.FAILED_PRECONDITION,
      message: 'An active pending invitation already exists.',
      details: [
        {
          typeUrl: 'type.googleapis.com/google.rpc.ErrorInfo',
          value: errInfoBytes,
        },
      ],
    }).finish();
    const md = new Metadata();
    md.set('grpc-status-details-bin', Buffer.from(rpcStatusBytes));
    const serviceErr = makeServiceError(
      status.FAILED_PRECONDITION,
      'An active pending invitation already exists.',
    );
    serviceErr.metadata = md;

    const stub = makeStub({
      createInvitation: (_req, _md, _opts, cb) => {
        cb(serviceErr, {} as never);
        return {} as never;
      },
    });
    const adapter = new FleetInvitationGrpcAdapter(makeClient(stub));
    try {
      await adapter.create({
        nodeId: 'node-1',
        idempotencyKey: 'idem-new-12345678',
        requestedTtlSeconds: 600,
        actor,
      });
      throw new Error('expected FleetConflictError');
    } catch (error) {
      expect(error).toBeInstanceOf(FleetConflictError);
      const conflict = error as FleetConflictError;
      expect(conflict.code).toBe('ACTIVE_INVITATION_EXISTS');
      expect(conflict.detail).toBe(
        'An active pending invitation already exists.',
      );
      expect(conflict.metadata).toEqual({
        existing_invitation_id: 'inv_01JACTIVE',
        expires_at: '2026-12-23T11:30:00.000Z',
      });
    }
  });

  test('revokeAgent respects custom timeoutMs and retryable=false', async () => {
    let calls = 0;
    let capturedDeadline: Date | undefined;
    const before = Date.now();
    const stub = makeStub({
      revokeAgent: (_req, _md, opts, cb) => {
        calls += 1;
        capturedDeadline = opts.deadline as Date;
        cb(makeServiceError(status.UNAVAILABLE, 'temp down'), {});
        return {} as never;
      },
    });
    await expect(
      new FleetRevocationGrpcAdapter(makeClient(stub, 3)).revokeAgent({
        agentId,
        enrollmentId,
        nodeId: 'node-1',
        reason: 'MANUAL_UNLINK',
        actor,
        timeoutMs: 2_500,
        retryable: false,
      }),
    ).rejects.toBeInstanceOf(FleetUnavailableError);
    expect(calls).toBe(1);
    expect(capturedDeadline).toBeDefined();
    expect(capturedDeadline!.getTime() - before).toBeLessThanOrEqual(3_000);
  });
});

import { Metadata, status, type ServiceError } from '@grpc/grpc-js';
import {
  EnrollmentOperationStatus,
  GateState,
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
import { FleetNodeEnrollmentGateGrpcAdapter } from '../fleet-node-enrollment-gate.grpc-adapter';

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
    getEnrollmentOperation: unsupported,
    getAgent: unsupported,
    listAgents: unsupported,
    getActiveAgentByNode: unsupported,
    closeEnrollmentGate: unsupported,
    completeEnrollmentGate: unsupported,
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
  test('maps invitation create, getByOperation (EXCHANGED -> REDEEMED), NOT_FOUND, and cancel', async () => {
    const expiresAt = new Date('2026-12-08T00:00:00.000Z');
    const stub = makeStub({
      createInvitation: (req, _md, _opts, cb) => {
        expect(req.operationId).toBe('op-1');
        expect(req.nodeId).toBe('node-1');
        expect(req.idempotencyKey).toBe('idem-1');
        expect(req.targetAgentId).toBe(agentId);
        cb(null, {
          operationId: 'op-1',
          invitationId: 'inv-1',
          nodeId: 'node-1',
          status: EnrollmentOperationStatus.ENROLLMENT_OPERATION_STATUS_PENDING,
          expiresAt,
          invitationToken: 'token-secret',
        });
        return {} as never;
      },
      getEnrollmentOperation: (req, _md, _opts, cb) => {
        if (req.operationId === 'missing-op') {
          cb(makeServiceError(status.NOT_FOUND, 'missing'), {});
          return {} as never;
        }
        cb(null, {
          operation: {
            operationId: 'op-1',
            invitationId: 'inv-1',
            nodeId: 'node-1',
            status:
              EnrollmentOperationStatus.ENROLLMENT_OPERATION_STATUS_EXCHANGED,
            agentId,
            enrollmentId,
          },
        });
        return {} as never;
      },
      cancelInvitation: (req, _md, _opts, cb) => {
        expect(req.operationId).toBe('op-1');
        cb(null, {
          operationId: 'op-1',
          invitationId: 'inv-1',
          nodeId: 'node-1',
          status:
            EnrollmentOperationStatus.ENROLLMENT_OPERATION_STATUS_CANCELLED,
        });
        return {} as never;
      },
    });
    const adapter = new FleetInvitationGrpcAdapter(makeClient(stub));

    const created = await adapter.create({
      nodeId: 'node-1',
      operationId: 'op-1',
      idempotencyKey: 'idem-1',
      requestedTtlSeconds: 600,
      targetAgentId: agentId,
      actor,
    });
    expect(created).toEqual({
      invitationId: 'inv-1',
      operationId: 'op-1',
      nodeId: 'node-1',
      status: 'PENDING',
      expiresAt,
      invitationToken: 'token-secret',
    });

    const fetched = await adapter.getByOperation({
      operationId: 'op-1',
      actor,
    });
    expect(fetched).toEqual({
      invitationId: 'inv-1',
      operationId: 'op-1',
      nodeId: 'node-1',
      status: 'REDEEMED',
      installationId: agentId,
      fleetBindingId: enrollmentId,
    });

    await expect(
      adapter.getByOperation({ operationId: 'missing-op', actor }),
    ).resolves.toBeNull();

    await adapter.cancel({
      invitationId: 'inv-1',
      operationId: 'op-1',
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

    await expect(
      adapter.findById({ installationId: unknownAbsentId, actor }),
    ).resolves.toEqual({
      installationId: unknownAbsentId,
      nodeId: null,
      status: 'UNKNOWN',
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
        },
      ],
      nextCursor: agentId,
    });
  });

  test('maps closeEnrollmentGate and completeEnrollmentGate and rejects JS-unsafe gateVersion', async () => {
    const stub = makeStub({
      closeEnrollmentGate: (_req, _md, _opts, cb) => {
        cb(null, {
          nodeId: 'node-1',
          operationId: 'op-gate',
          gateVersion: '4',
          previousState: GateState.GATE_STATE_OPEN,
          activeEnrollment: { agentId, enrollmentId },
        });
        return {} as never;
      },
      completeEnrollmentGate: (req, _md, _opts, cb) => {
        expect(req.gateVersion).toBe('4');
        expect(req.state).toBe(GateState.GATE_STATE_CLOSED);
        cb(null, {
          nodeId: 'node-1',
          operationId: 'op-gate',
          gateVersion: '5',
          state: GateState.GATE_STATE_CLOSED,
        });
        return {} as never;
      },
    });
    const adapter = new FleetNodeEnrollmentGateGrpcAdapter(makeClient(stub));
    const gate = await adapter.closeEnrollmentGate({
      nodeId: 'node-1',
      operationId: 'op-gate',
      actor,
    });
    expect(gate).toEqual({
      nodeId: 'node-1',
      operationId: 'op-gate',
      version: 4,
      previousState: 'OPEN',
      activeBinding: {
        installationId: agentId,
        bindingId: enrollmentId,
      },
    });
    await expect(
      adapter.completeEnrollmentGate({ gate, state: 'CLOSED', actor }),
    ).resolves.toBeUndefined();

    const overflowStub = makeStub({
      closeEnrollmentGate: (_req, _md, _opts, cb) => {
        cb(null, {
          nodeId: 'node-1',
          operationId: 'op-gate',
          gateVersion: '9007199254740992',
          previousState: GateState.GATE_STATE_OPEN,
        });
        return {} as never;
      },
    });
    await expect(
      new FleetNodeEnrollmentGateGrpcAdapter(
        makeClient(overflowStub),
      ).closeEnrollmentGate({
        nodeId: 'node-1',
        operationId: 'op-gate',
        actor,
      }),
    ).rejects.toBeInstanceOf(FleetProtocolError);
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
        operationId: 'op-1',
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
        operationId: 'op-1',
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
    ).resolves.toEqual({
      installationId: agentId,
      nodeId: 'node-1',
      status: 'ACTIVE',
      fleetBindingId: enrollmentId,
    });
    expect(unavailableCalls).toBe(2);
  });
});

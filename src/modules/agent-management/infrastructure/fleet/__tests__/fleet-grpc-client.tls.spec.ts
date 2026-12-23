import { Server, ServerCredentials, type handleUnaryCall } from '@grpc/grpc-js';
import {
  type FleetServiceServer,
  type GetAgentRequest,
  type GetAgentResponse,
  FleetServiceService,
  TrustStatus,
} from '@/generated/arimms/fleet/v1/fleet';
import { FleetUnavailableError } from '../../../application/ports/fleet/fleet-errors';
import { FleetGrpcClient, type FleetGrpcConfig } from '../fleet-grpc-client';
import { FleetInstallationGrpcAdapter } from '../fleet-installation.grpc-adapter';
import { createTlsFixtures, type TlsFixtures } from './fixtures/tls-fixtures';

const actor = { actorId: 'test-actor', requestId: 'req-grpc-tls-1' };
const agentId = '11111111-1111-4111-8111-111111111111';
const enrollmentId = '22222222-2222-4222-8222-222222222222';

describe('FleetGrpcClient mTLS integration', () => {
  let fixtures: TlsFixtures;
  let server: Server | undefined;
  let target: string;
  let hits: number;
  let lastRequestId: string | undefined;

  beforeAll(() => {
    fixtures = createTlsFixtures();
  }, 30_000);

  afterAll(() => {
    fixtures?.cleanup();
  });

  async function startServer(identity = fixtures.server): Promise<void> {
    hits = 0;
    lastRequestId = undefined;
    const grpcServer = new Server();
    const getAgent: handleUnaryCall<GetAgentRequest, GetAgentResponse> = (
      call,
      callback,
    ) => {
      hits += 1;
      const values = call.metadata.get('x-request-id');
      lastRequestId = typeof values[0] === 'string' ? values[0] : undefined;
      callback(null, {
        agent: {
          agentId: call.request.agentId,
          nodeId: 'node-1',
          enrollmentId,
          trustStatus: TrustStatus.TRUST_STATUS_ACTIVE,
        },
      });
    };

    const handlers: FleetServiceServer = {
      createInvitation: (_call, cb) => cb(null, {} as never),
      cancelInvitation: (_call, cb) => cb(null, {}),
      listInvitations: (_call, cb) => cb(null, { items: [] }),
      getAgent,
      listAgents: (_call, cb) => cb(null, { items: [] }),
      getActiveAgentByNode: (_call, cb) => cb(null, {}),
      revokeAgent: (_call, cb) => cb(null, {}),
      getInventorySummary: (_call, cb) => cb(null, {}),
    };
    grpcServer.addService(FleetServiceService, handlers);

    const creds = ServerCredentials.createSsl(
      Buffer.from(fixtures.clientCA, 'utf8'),
      [
        {
          private_key: Buffer.from(identity.key, 'utf8'),
          cert_chain: Buffer.from(identity.cert, 'utf8'),
        },
      ],
      true,
    );

    const port = await new Promise<number>((resolve, reject) => {
      grpcServer.bindAsync('127.0.0.1:0', creds, (err, boundPort) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(boundPort);
      });
    });

    server = grpcServer;
    target = `127.0.0.1:${port}`;
  }

  afterEach(() => {
    if (!server) return;
    const active = server;
    server = undefined;
    active.forceShutdown();
  });

  function config(overrides: Partial<FleetGrpcConfig> = {}): FleetGrpcConfig {
    return {
      target,
      clientCertificate: fixtures.client.cert,
      clientKey: fixtures.client.key,
      caCertificate: fixtures.fleetCA,
      timeoutMs: 3_000,
      maxRetries: 0,
      maxRetryDelayMs: 500,
      ...overrides,
    };
  }

  async function expectRejected(
    overrides: Partial<FleetGrpcConfig>,
  ): Promise<void> {
    const client = new FleetGrpcClient(config(overrides));
    try {
      await expect(
        new FleetInstallationGrpcAdapter(client).findById({
          installationId: agentId,
          actor,
        }),
      ).rejects.toBeInstanceOf(FleetUnavailableError);
      expect(hits).toBe(0);
    } finally {
      client.onModuleDestroy();
    }
  }

  test('accepts valid Core mTLS identity and forwards x-request-id', async () => {
    await startServer();
    const client = new FleetGrpcClient(config());
    try {
      const result = await new FleetInstallationGrpcAdapter(client).findById({
        installationId: agentId,
        actor,
      });
      expect(result).toEqual({
        installationId: agentId,
        nodeId: 'node-1',
        status: 'ACTIVE',
        fleetBindingId: enrollmentId,
        hostname: null,
        primaryIp: null,
        os: null,
        osVersion: null,
        env: null,
        collectorVersion: null,
        startedAt: null,
        connectivity: 'OFFLINE',
        lastSeenAt: null,
        configState: 'UNASSIGNED',
        managedBy: null,
        policy: null,
      });
      expect(hits).toBe(1);
      expect(lastRequestId).toBe(actor.requestId);
    } finally {
      client.onModuleDestroy();
    }
  });

  test('rejects wrong custom CA', async () => {
    await startServer();
    await expectRejected({ caCertificate: fixtures.otherCA });
  });

  test('rejects invalid PEM custom CA', async () => {
    await startServer();
    await expectRejected({ caCertificate: 'not a PEM certificate' });
  });

  test('default roots reject unknown private CA when CA omitted', async () => {
    await startServer();
    await expectRejected({ caCertificate: undefined });
  });

  test('rejects server certificate with mismatched SAN', async () => {
    await startServer(fixtures.wrongHost);
    await expectRejected({});
  });

  test('rejects untrusted client certificate CA', async () => {
    await startServer();
    await expectRejected({
      clientCertificate: fixtures.untrustedClient.cert,
      clientKey: fixtures.untrustedClient.key,
    });
  });

  test('rejects mismatched client private key', async () => {
    await startServer();
    await expectRejected({ clientKey: fixtures.untrustedClient.key });
  });

  test('rejects missing client certificate or key', async () => {
    await startServer();
    await expectRejected({ clientCertificate: '', clientKey: '' });
  });

  test('closes underlying channel on module destroy', () => {
    const close = jest.fn();
    const stub = { close } as unknown as NonNullable<
      ConstructorParameters<typeof FleetGrpcClient>[1]
    >;
    const client = new FleetGrpcClient(
      {
        target: '127.0.0.1:18083',
        clientCertificate: fixtures.client.cert,
        clientKey: fixtures.client.key,
        caCertificate: fixtures.fleetCA,
        timeoutMs: 3_000,
        maxRetries: 0,
        maxRetryDelayMs: 500,
      },
      stub,
    );
    client.onModuleDestroy();
    expect(close).toHaveBeenCalledTimes(1);
  });
});

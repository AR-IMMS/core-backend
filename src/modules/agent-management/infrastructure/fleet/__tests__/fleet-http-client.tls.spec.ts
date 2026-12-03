import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import type { TLSSocket } from 'node:tls';
import {
  FleetHttpClient,
  createFleetHttpsAgent,
  type FleetHttpConfig,
  type FleetHttpRequest,
} from '../fleet-http-client';
import { FleetUnavailableError } from '../../../application/ports/fleet/fleet-errors';
import { createTlsFixtures, type TlsFixtures } from './fixtures/tls-fixtures';

const request: FleetHttpRequest = {
  method: 'GET',
  path: '/probe',
  actor: { actorId: 'test-actor', requestId: 'test-request' },
  operationId: 'test-operation',
};

describe('FleetHttpClient TLS integration', () => {
  let fixtures: TlsFixtures;
  let server: Server | undefined;
  let baseUrl: string;
  let hits: number;

  beforeAll(() => {
    fixtures = createTlsFixtures();
  }, 30_000);
  afterAll(() => {
    fixtures?.cleanup();
  });

  async function startServer(identity = fixtures.server): Promise<void> {
    hits = 0;
    server = createServer(
      {
        ...identity,
        ca: fixtures.clientCA,
        requestCert: true,
        rejectUnauthorized: true,
      },
      (req, res) => {
        hits += 1;
        const socket = req.socket as TLSSocket;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            authorized: socket.authorized,
            cn: socket.getPeerCertificate().subject.CN,
          }),
        );
      },
    );
    const active = server;
    await new Promise<void>((resolve, reject) => {
      active.once('error', reject);
      active.listen(0, '127.0.0.1', () => {
        active.removeListener('error', reject);
        resolve();
      });
    });
    baseUrl = `https://127.0.0.1:${(active.address() as AddressInfo).port}/`;
  }

  afterEach(async () => {
    if (!server) return;
    const active = server;
    server = undefined;
    await new Promise<void>((resolve, reject) => {
      active.close((error) => (error ? reject(error) : resolve()));
      active.closeAllConnections();
    });
  });

  function config(overrides: Partial<FleetHttpConfig> = {}): FleetHttpConfig {
    return {
      baseUrl,
      clientCertificate: fixtures.client.cert,
      clientKey: fixtures.client.key,
      caCertificate: fixtures.fleetCA,
      timeoutMs: 3_000,
      maxRetries: 0,
      maxResponseBytes: 8192,
      maxRetryDelayMs: 1000,
      ...overrides,
    };
  }

  async function expectRejected(
    overrides: Partial<FleetHttpConfig>,
  ): Promise<void> {
    await expect(
      new FleetHttpClient(config(overrides)).request(request),
    ).rejects.toBeInstanceOf(FleetUnavailableError);
    expect(hits).toBe(0);
  }

  test('CORE-TLS-01 accepts correct CA and authenticated client identity', async () => {
    await startServer();
    await expect(
      new FleetHttpClient(config()).request(request),
    ).resolves.toEqual({ authorized: true, cn: 'core-client' });
    expect(hits).toBe(1);
  });
  test('CORE-TLS-02 rejects wrong custom CA', async () => {
    await startServer();
    await expectRejected({ caCertificate: fixtures.otherCA });
  });
  test('CORE-TLS-03 rejects invalid custom CA', async () => {
    await startServer();
    await expectRejected({ caCertificate: 'not a PEM certificate' });
  });
  test('CORE-TLS-04 selects default roots when CA is omitted', () => {
    const agent = createFleetHttpsAgent(config({ caCertificate: undefined }));
    try {
      expect(agent.options.ca).toBeUndefined();
      expect(agent.options.rejectUnauthorized).toBe(true);
    } finally {
      agent.destroy();
    }
  });
  test('CORE-TLS-05 default roots reject unknown private CA', async () => {
    await startServer();
    await expectRejected({ caCertificate: undefined });
  });
  test('CORE-TLS-06 rejects incorrect server SAN', async () => {
    await startServer(fixtures.wrongHost);
    await expectRejected({});
  });
  test('CORE-TLS-07 rejects untrusted client issuer', async () => {
    await startServer();
    await expectRejected({
      clientCertificate: fixtures.untrustedClient.cert,
      clientKey: fixtures.untrustedClient.key,
    });
  });
  test('CORE-TLS-08 rejects mismatched client key', async () => {
    await startServer();
    await expectRejected({ clientKey: fixtures.untrustedClient.key });
  });
  test('CORE-TLS-09 passes only configured CA to Node TLS agent', () => {
    const agent = createFleetHttpsAgent(config());
    try {
      expect(agent.options.ca).toBe(fixtures.fleetCA);
      expect(agent.options.rejectUnauthorized).toBe(true);
    } finally {
      agent.destroy();
    }
  });
  test('CORE-TLS-10 rejects missing client identity', async () => {
    await startServer();
    await expectRejected({ clientCertificate: '', clientKey: '' });
  });
});

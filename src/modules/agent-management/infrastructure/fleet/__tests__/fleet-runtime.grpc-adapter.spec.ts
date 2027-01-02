import { type AgentRuntimeServiceClient } from '@/generated-fleet/fleet/identity/v1/runtime';
import { FleetRuntimeService } from '../../../application/fleet/fleet-runtime.service';
import type { FleetConfigurationPort } from '../../../application/ports/fleet/fleet-configuration.port';
import {
  FleetGrpcClient,
  type FleetGrpcServiceStub,
} from '../fleet-grpc-client';
import { FleetRuntimeGrpcAdapter } from '../fleet-runtime.grpc-adapter';

const actor = { actorId: 'actor-1', requestId: 'req-1' };
const agentId = '11111111-1111-4111-8111-111111111111';
const revisionId = '22222222-2222-4222-8222-222222222222';

function makeClient(): FleetGrpcClient {
  const dummyStub: FleetGrpcServiceStub = {
    createInvitation: () => ({}) as never,
    cancelInvitation: () => ({}) as never,
    listInvitations: () => ({}) as never,
    getAgent: () => ({}) as never,
    listAgents: () => ({}) as never,
    getActiveAgentByNode: () => ({}) as never,
    revokeAgent: () => ({}) as never,
    close: jest.fn(),
  };
  return new FleetGrpcClient(
    {
      target: '127.0.0.1:18083',
      clientCertificate: 'cert',
      clientKey: 'key',
      timeoutMs: 5_000,
      maxRetries: 1,
      maxRetryDelayMs: 50,
    },
    dummyStub,
    () => Promise.resolve(),
  );
}

describe('FleetRuntimeGrpcAdapter & FleetRuntimeService', () => {
  test('maps configured_env_keys on getAgentRuntime and required/missing env vars on checkCompatibility', async () => {
    const stub = {
      getAgentRuntime: ((
        req: { agentId: string },
        _md: unknown,
        _opts: unknown,
        cb: (err: Error | null, res?: unknown) => void,
      ) => {
        expect(req.agentId).toBe(agentId);
        cb(null, {
          agentId,
          live: true,
          os: 'linux',
          env: 'prod',
          serviceName: 'ar-imms-otelcol',
          serviceVersion: '0.2.0',
          hostTags: {},
          configuredEnvKeys: ['API_KEY', 'REDIS_PASSWORD'],
          advertisedCapabilities: ['ReportsAvailableComponents'],
          availableComponents: {
            complete: true,
            items: [{ kind: 'receiver', type: 'otlp' }],
          },
          lifecycleStatus: 'STALE',
          staleSince: new Date('2027-01-02T07:00:00.000Z'),
        });
        return {} as never;
      }) as unknown as AgentRuntimeServiceClient['getAgentRuntime'],
      checkCompatibility: ((
        req: { agentId: string; requiredEnvVars?: string[] },
        _md: unknown,
        _opts: unknown,
        cb: (err: Error | null, res?: unknown) => void,
      ) => {
        expect(req.agentId).toBe(agentId);
        expect(req.requiredEnvVars).toEqual(['REDIS_PASSWORD', 'DB_TOKEN']);
        cb(null, {
          compatible: false,
          reason: 'MISSING_ENV_VARS',
          missing: [],
          missingEnvVars: ['DB_TOKEN'],
        });
        return {} as never;
      }) as unknown as AgentRuntimeServiceClient['checkCompatibility'],
      close: jest.fn(),
    } as unknown as AgentRuntimeServiceClient;

    const adapter = new FleetRuntimeGrpcAdapter(makeClient(), stub);
    const runtime = await adapter.getAgentRuntime(agentId, actor);
    expect(runtime.configured_env_keys).toEqual(['API_KEY', 'REDIS_PASSWORD']);
    expect(runtime.lifecycle_status).toBe('STALE');
    expect(runtime.stale_since).toBe('2027-01-02T07:00:00.000Z');

    const configPort = {
      getRevision: jest.fn().mockResolvedValue({
        revision_id: revisionId,
        sha256: 'a'.repeat(64),
        required_components: [{ kind: 'receiver', type: 'otlp' }],
        referenced_env_vars: ['REDIS_PASSWORD', 'DB_TOKEN'],
        source: 'RAW_YAML',
        status: 'VALIDATED',
        created_by: 'admin',
        created_at: '2026-12-17T00:00:00.000Z',
      }),
    } as unknown as FleetConfigurationPort;

    const service = new FleetRuntimeService(adapter, configPort);
    const compat = await service.checkCompatibility(
      { agentId, revisionId },
      actor,
    );
    expect(compat).toEqual({
      compatible: false,
      reason: 'MISSING_ENV_VARS',
      missing: [],
      missing_env_vars: ['DB_TOKEN'],
    });
  });
});

import { Metadata, status, type ServiceError } from '@grpc/grpc-js';
import {
  RevisionSource,
  RevisionStatus,
  type ConfigurationServiceClient,
} from '@/generated-fleet/fleet/v1/configuration';
import { ErrorInfo } from '@/generated-fleet/google/rpc/error_details';
import { Status } from '@/generated-fleet/google/rpc/status';
import { FleetInvalidRequestError } from '../../../application/ports/fleet/fleet-errors';
import { FleetConfigurationGrpcAdapter } from '../fleet-configuration.grpc-adapter';
import { FleetGrpcClient } from '../fleet-grpc-client';

const actor = { actorId: 'actor-1', requestId: 'req-1' };

function makeClient(): FleetGrpcClient {
  return new FleetGrpcClient(
    {
      target: '127.0.0.1:18083',
      clientCertificate: 'cert',
      clientKey: 'key',
      timeoutMs: 5_000,
      maxRetries: 0,
      maxRetryDelayMs: 10,
    },
    undefined,
    () => Promise.resolve(),
  );
}

function makeStub(
  overrides: Partial<ConfigurationServiceClient> = {},
): ConfigurationServiceClient {
  const unsupported = () => {
    throw new Error('unexpected RPC invocation');
  };
  return {
    createRevision: unsupported,
    getRevision: unsupported,
    listRevisions: unsupported,
    validateConfig: unsupported,
    listCatalogComponents: unsupported,
    listTemplates: unsupported,
    instantiateTemplate: unsupported,
    instantiateTemplateBundle: unsupported,
    composeRevision: unsupported,
    close: jest.fn(),
    ...overrides,
  } as unknown as ConfigurationServiceClient;
}

describe('FleetConfigurationGrpcAdapter', () => {
  test('maps catalog platforms and template stack/signal/platforms metadata', async () => {
    const stub = makeStub({
      listCatalogComponents: ((req, _md, _opts, cb) => {
        expect(req.kind).toBe('receiver');
        cb(null, {
          catalogVersion: 'v0.2.0',
          items: [
            {
              kind: 'receiver',
              type: 'journald',
              displayName: 'Journald Receiver',
              description: 'Linux journald',
              supportedSignals: ['logs'],
              jsonSchema: '{"type":"object"}',
              supervisorManaged: false,
              platforms: ['linux'],
            },
          ],
        });
      }) as ConfigurationServiceClient['listCatalogComponents'],
      listTemplates: ((_req, _md, _opts, cb) => {
        cb(null, {
          items: [
            {
              templateId: 'redis-metrics-otlp',
              name: 'Redis Metrics',
              description: 'Collects Redis metrics',
              paramsSchemaJson: '{"type":"object"}',
              requiredComponents: [{ kind: 'receiver', type: 'redis' }],
              stack: 'redis',
              signal: 'metrics',
              platforms: ['linux', 'windows'],
            },
            {
              templateId: 'local-otlp-traces-logs',
              name: 'Legacy OTLP',
              description: 'Legacy template',
              paramsSchemaJson: '{}',
              requiredComponents: [{ kind: 'receiver', type: 'otlp' }],
              stack: '',
              signal: '',
              platforms: ['linux', 'windows'],
            },
          ],
          nextCursor: '',
        });
      }) as ConfigurationServiceClient['listTemplates'],
    });

    const adapter = new FleetConfigurationGrpcAdapter(makeClient(), stub);
    const catalog = await adapter.listCatalogComponents('receiver', actor);
    expect(catalog.catalog_version).toBe('v0.2.0');
    expect(catalog.items[0]?.platforms).toEqual(['linux']);

    const templates = await adapter.listTemplates({ limit: 20 }, actor);
    expect(templates.items).toHaveLength(2);
    expect(templates.items[0]).toMatchObject({
      template_id: 'redis-metrics-otlp',
      stack: 'redis',
      signal: 'metrics',
      platforms: ['linux', 'windows'],
    });
    expect(templates.items[1]).not.toHaveProperty('stack');
    expect(templates.items[1]).not.toHaveProperty('signal');
    expect(templates.items[1]?.platforms).toEqual(['linux', 'windows']);
  });

  test('maps instantiateTemplateBundle, composeRevision, and getRevision referenced_env_vars', async () => {
    const createdAt = new Date('2026-12-15T10:00:00.000Z');
    const stub = makeStub({
      instantiateTemplateBundle: ((req, _md, _opts, cb) => {
        expect(req.items).toEqual([
          { templateId: 'redis-metrics-otlp', paramsJson: '{}' },
          { templateId: 'redis-logs-otlp', paramsJson: '{}' },
        ]);
        expect(req.inheritLive).toBe(false);
        cb(null, {
          draftJson: '{"schema_version":"v1","pipelines":[]}',
          rawYamlPreview: 'receivers:\n  redis:\n',
          requiredComponents: [
            { kind: 'receiver', type: 'file_log' },
            { kind: 'receiver', type: 'redis' },
          ],
          referencedEnvVars: ['REDIS_PASSWORD'],
        });
      }) as ConfigurationServiceClient['instantiateTemplateBundle'],
      composeRevision: ((req, _md, _opts, cb) => {
        expect(req.dryRun).toBe(false);
        cb(null, {
          valid: true,
          rawYaml: 'receivers:\n  redis:\n',
          requiredComponents: [{ kind: 'receiver', type: 'redis' }],
          diagnostics: [],
          deduplicated: false,
          referencedEnvVars: ['REDIS_PASSWORD'],
          revision: {
            revisionId: '11111111-1111-4111-8111-111111111111',
            name: 'redis-bundle',
            sha256: 'b'.repeat(64),
            rawYaml: 'receivers:\n  redis:\n',
            requiredComponents: [{ kind: 'receiver', type: 'redis' }],
            source: RevisionSource.REVISION_SOURCE_COMPOSER,
            status: RevisionStatus.REVISION_STATUS_VALIDATED,
            description: 'Redis bundle',
            createdBy: 'actor-1',
            createdAt,
            referencedEnvVars: ['REDIS_PASSWORD'],
          },
        });
      }) as ConfigurationServiceClient['composeRevision'],
      getRevision: ((_req, _md, _opts, cb) => {
        cb(null, {
          revision: {
            revisionId: '11111111-1111-4111-8111-111111111111',
            name: '',
            sha256: 'b'.repeat(64),
            rawYaml: 'receivers:\n  redis:\n',
            requiredComponents: [{ kind: 'receiver', type: 'redis' }],
            source: RevisionSource.REVISION_SOURCE_UNSPECIFIED,
            status: RevisionStatus.REVISION_STATUS_UNSPECIFIED,
            description: '',
            createdBy: 'actor-1',
            createdAt,
            referencedEnvVars: ['REDIS_PASSWORD'],
          },
        });
      }) as ConfigurationServiceClient['getRevision'],
      listRevisions: ((_req, _md, _opts, cb) => {
        cb(null, {
          items: [
            {
              revisionId: '11111111-1111-4111-8111-111111111111',
              name: 'linux-base',
              sha256: 'c'.repeat(64),
              requiredComponents: [{ kind: 'receiver', type: 'otlp' }],
              source: RevisionSource.REVISION_SOURCE_RAW_YAML,
              status: RevisionStatus.REVISION_STATUS_VALIDATED,
              description: '',
              createdBy: 'actor-1',
              createdAt,
            },
          ],
          nextCursor: '',
        });
      }) as ConfigurationServiceClient['listRevisions'],
      createRevision: ((req, _md, _opts, cb) => {
        expect(req.name).toBe('linux-base');
        cb(null, {
          deduplicated: false,
          revision: {
            revisionId: '11111111-1111-4111-8111-111111111111',
            name: req.name,
            sha256: 'c'.repeat(64),
            rawYaml: req.rawYaml,
            requiredComponents: [{ kind: 'receiver', type: 'otlp' }],
            source: RevisionSource.REVISION_SOURCE_RAW_YAML,
            status: RevisionStatus.REVISION_STATUS_VALIDATED,
            description: req.description,
            createdBy: 'actor-1',
            createdAt,
            referencedEnvVars: [],
          },
        });
      }) as ConfigurationServiceClient['createRevision'],
    });

    const adapter = new FleetConfigurationGrpcAdapter(makeClient(), stub);
    const bundle = await adapter.instantiateTemplateBundle(
      {
        items: [
          { templateId: 'redis-metrics-otlp', paramsJson: '{}' },
          { templateId: 'redis-logs-otlp', paramsJson: '{}' },
        ],
      },
      actor,
    );
    expect(bundle.referenced_env_vars).toEqual(['REDIS_PASSWORD']);

    const composed = await adapter.composeRevision(
      {
        composerJson: '{"schema_version":"v1"}',
        dryRun: false,
        name: 'redis-bundle',
        description: 'Redis bundle',
      },
      actor,
    );
    expect(composed.referenced_env_vars).toEqual(['REDIS_PASSWORD']);
    expect(composed.revision?.referenced_env_vars).toEqual(['REDIS_PASSWORD']);
    expect(composed.revision?.name).toBe('redis-bundle');
    expect(composed.revision?.description).toBe('Redis bundle');

    const rev = await adapter.getRevision(
      '11111111-1111-4111-8111-111111111111',
      actor,
    );
    expect(rev.referenced_env_vars).toEqual(['REDIS_PASSWORD']);
    expect(rev.name).toBeNull();
    expect(rev.description).toBeNull();
    expect(rev.source).toBe('RAW_YAML');
    expect(rev.status).toBe('VALIDATED');

    const created = await adapter.createRevision(
      { rawYaml: 'receivers:\n  otlp:\n', name: 'linux-base' },
      actor,
    );
    expect(created.revision.name).toBe('linux-base');
    expect(created.revision.description).toBeNull();

    const list = await adapter.listRevisions({ limit: 10 }, actor);
    expect(list.items[0]).toMatchObject({
      name: 'linux-base',
      description: null,
      source: 'RAW_YAML',
      status: 'VALIDATED',
    });
  });

  test('maps TEMPLATE_BUNDLE_CONFLICT gRPC error to FleetInvalidRequestError', async () => {
    const errInfoBytes = ErrorInfo.encode({
      reason: 'TEMPLATE_BUNDLE_CONFLICT',
      domain: 'fleet.arimms.internal',
      metadata: {},
    }).finish();
    const statusBytes = Buffer.from(
      Status.encode({
        code: status.INVALID_ARGUMENT,
        message: 'conflicting processor memory_limiter',
        details: [
          {
            typeUrl: 'type.googleapis.com/google.rpc.ErrorInfo',
            value: errInfoBytes,
          },
        ],
      }).finish(),
    );
    const md = new Metadata();
    md.set('grpc-status-details-bin', statusBytes);
    const grpcErr = new Error(
      'conflicting processor memory_limiter',
    ) as ServiceError;
    grpcErr.code = status.INVALID_ARGUMENT;
    grpcErr.details = 'conflicting processor memory_limiter';
    grpcErr.metadata = md;

    const stub = makeStub({
      instantiateTemplateBundle: ((_req, _md, _opts, cb) => {
        cb(grpcErr, undefined as never);
      }) as ConfigurationServiceClient['instantiateTemplateBundle'],
    });

    const adapter = new FleetConfigurationGrpcAdapter(makeClient(), stub);
    await expect(
      adapter.instantiateTemplateBundle(
        { items: [{ templateId: 'redis-metrics-otlp', paramsJson: '{}' }] },
        actor,
      ),
    ).rejects.toMatchObject({
      name: FleetInvalidRequestError.name,
      code: 'TEMPLATE_BUNDLE_CONFLICT',
    });
  });

  test('maps validateConfig valid, required_components, referenced_env_vars, and diagnostics', async () => {
    const stub = makeStub({
      validateConfig: ((req, _md, _opts, cb) => {
        expect(req.rawYaml).toBe('receivers:\n  otlp:\n');
        cb(null, {
          valid: true,
          requiredComponents: [{ kind: 'receiver', type: 'otlp' }],
          referencedEnvVars: ['OTLP_TOKEN'],
          diagnostics: ['ok'],
        });
      }) as ConfigurationServiceClient['validateConfig'],
    });

    const adapter = new FleetConfigurationGrpcAdapter(makeClient(), stub);
    const result = await adapter.validateConfig('receivers:\n  otlp:\n', actor);
    expect(result).toEqual({
      valid: true,
      required_components: [{ kind: 'receiver', type: 'otlp' }],
      referenced_env_vars: ['OTLP_TOKEN'],
      diagnostics: ['ok'],
    });
  });
});

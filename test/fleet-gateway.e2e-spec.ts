import { Test } from '@nestjs/testing';
import { APP_FILTER, Reflector } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Server } from 'node:http';
import request from 'supertest';
import { ClsModule, ClsService } from 'nestjs-cls';
import { LoggerModule, PinoLogger } from 'nestjs-pino';
import type { OutboxWriterPort, UnitOfWorkPort } from '@platform/events';
import { CoreZodValidationPipe } from '@platform/http/validation/zod-validation.pipe';
import { ProblemDetailsExceptionFilter } from '@platform/http/errors/problem-details.filter';
import { HumanAccessGuard } from '@modules/iam/presentation/human-access.guard';
import { HumanPermissionGuard } from '@modules/iam/presentation/human-permission.guard';
import { PermissionCatalogService } from '@modules/iam/application/permission-catalog.service';
import type {
  AccessTokenVerifierPort,
  HumanSessionAccessPort,
} from '@modules/iam/application/ports/human-session-access.port';
import { resolveEffectivePermissions } from '@modules/iam/domain/role-permissions';
import { AuditEventConsumer } from '@modules/audit/application/audit-event.consumer';
import { ListAuditEventsUseCase } from '@modules/audit/application/list-audit-events.use-case';
import { FleetAuditController } from '@modules/audit/presentation/fleet-audit.controller';
import type { AuditRecord } from '@modules/audit/domain/audit-record';
import type { AuditEventListQuery } from '@modules/audit/domain/audit-query';
import { FleetAuditEmitter } from '@modules/agent-management/application/fleet/fleet-audit-emitter';
import { FleetConfigurationService } from '@modules/agent-management/application/fleet/fleet-configuration.service';
import { FleetRolloutService } from '@modules/agent-management/application/fleet/fleet-rollout.service';
import { FleetOperationsService } from '@modules/agent-management/application/fleet/fleet-operations.service';
import { FleetRuntimeService } from '@modules/agent-management/application/fleet/fleet-runtime.service';
import { FleetOperationController } from '@modules/agent-management/presentation/fleet-enrollment/fleet-management.controllers';
import { FleetConfigurationController } from '@modules/agent-management/presentation/fleet-management/fleet-configuration.controller';
import { FleetRolloutController } from '@modules/agent-management/presentation/fleet-management/fleet-rollout.controller';
import { FleetOperationsController } from '@modules/agent-management/presentation/fleet-management/fleet-operations.controller';
import { FleetRuntimeController } from '@modules/agent-management/presentation/fleet-management/fleet-runtime.controller';
import {
  FleetBranchDeferredError,
  FleetConflictError,
} from '@modules/agent-management/application/ports/fleet/fleet-errors';
import type { FleetConfigurationPort } from '@modules/agent-management/application/ports/fleet/fleet-configuration.port';
import type { FleetRolloutPort } from '@modules/agent-management/application/ports/fleet/fleet-rollout.port';
import type { FleetOperationsPort } from '@modules/agent-management/application/ports/fleet/fleet-operations.port';
import type { FleetRuntimePort } from '@modules/agent-management/application/ports/fleet/fleet-runtime.port';

describe('Fleet Gateway Full-Stack REST -> RBAC -> RFC 7807 -> Audit E2E', () => {
  const agentId = '11111111-1111-4111-8111-111111111111';
  const revId = '22222222-2222-4222-8222-222222222222';
  const depId = '33333333-3333-4333-8333-333333333333';
  const polId = '44444444-4444-4444-8444-444444444444';
  const opId = '55555555-5555-4555-8555-555555555555';
  const canaryValue = 'canary-e2e-redaction-fixture';

  let app: INestApplication;
  const persistedAuditRecords: AuditRecord[] = [];
  const consumer = new AuditEventConsumer(
    {
      appendIfAbsent: (rec) => {
        persistedAuditRecords.push(rec);
        return Promise.resolve('inserted');
      },
    },
    new PermissionCatalogService(),
  );

  beforeAll(async () => {
    const unitOfWork: UnitOfWorkPort = {
      run: <T>(work: (ctx: never) => Promise<T>) => work({} as never),
    };
    const outbox: OutboxWriterPort = {
      append: async (fact) => {
        await consumer.handle(fact);
      },
    };
    const auditEmitter = new FleetAuditEmitter(unitOfWork, outbox);

    const configPort: FleetConfigurationPort = {
      createRevision: jest.fn((input) => {
        if (input.rawYaml.includes(canaryValue)) {
          return Promise.reject(
            new FleetConflictError(
              'SECRET_LITERAL_REJECTED',
              'Plaintext secret literal rejected by SecretGuard',
              'BRANCH[G02-P04-VaultKMSSecretInjection]',
              'USE_ENV_PLACEHOLDER',
            ),
          );
        }
        return Promise.resolve({
          deduplicated: false,
          revision: {
            revision_id: revId,
            config_id: null,
            version: null,
            name: input.name ?? null,
            sha256: 'a'.repeat(64),
            raw_yaml: input.rawYaml,
            required_components: [{ kind: 'receiver', type: 'otlp' }],
            source: 'RAW_YAML',
            status: 'VALIDATED',
            description: input.description ?? null,
            change_note: input.description ?? null,
            created_by: 'admin-1',
            created_at: '2026-12-09T02:00:00.000Z',
          },
        });
      }),
      getRevision: jest.fn().mockResolvedValue({
        revision_id: revId,
        config_id: null,
        version: null,
        name: null,
        sha256: 'a'.repeat(64),
        raw_yaml: 'receivers:\n  otlp:\n',
        required_components: [{ kind: 'receiver', type: 'otlp' }],
        source: 'COMPOSER',
        status: 'VALIDATED',
        description: null,
        change_note: null,
        created_by: 'admin-1',
        created_at: '2026-12-09T02:00:00.000Z',
      }),
      listRevisions: jest
        .fn()
        .mockResolvedValue({ items: [], next_cursor: null }),
      validateConfig: jest.fn().mockResolvedValue({
        valid: true,
        required_components: [{ kind: 'receiver', type: 'otlp' }],
        referenced_env_vars: ['OTLP_TOKEN'],
        diagnostics: [],
      }),
      listCatalogComponents: jest.fn().mockResolvedValue({
        catalog_version: 'v0.1.0',
        items: [],
      }),
      listTemplates: jest
        .fn()
        .mockResolvedValue({ items: [], next_cursor: null }),
      instantiateTemplate: jest.fn().mockResolvedValue({
        draft_json: {},
        raw_yaml_preview: 'receivers:\n  otlp:\n',
        required_components: [{ kind: 'receiver', type: 'otlp' }],
        referenced_env_vars: [],
      }),
      instantiateTemplateBundle: jest.fn().mockResolvedValue({
        draft_json: { schema_version: 'v1', pipelines: [] },
        raw_yaml_preview: 'receivers:\n  redis:\n',
        required_components: [
          { kind: 'receiver', type: 'file_log' },
          { kind: 'receiver', type: 'redis' },
        ],
        referenced_env_vars: ['REDIS_PASSWORD'],
      }),
      composeRevision: jest.fn((input) => {
        if (input.dryRun) {
          return Promise.resolve({
            valid: true,
            raw_yaml: 'receivers:\n  otlp:\n',
            required_components: [{ kind: 'receiver', type: 'otlp' }],
            referenced_env_vars: ['REDIS_PASSWORD'],
            diagnostics: [],
          });
        }
        return Promise.resolve({
          valid: true,
          raw_yaml: 'receivers:\n  otlp:\n',
          required_components: [{ kind: 'receiver', type: 'otlp' }],
          referenced_env_vars: ['REDIS_PASSWORD'],
          diagnostics: [],
          deduplicated: false,
          revision: {
            revision_id: revId,
            config_id: null,
            version: null,
            name: input.name ?? null,
            sha256: 'a'.repeat(64),
            raw_yaml: 'receivers:\n  otlp:\n',
            required_components: [{ kind: 'receiver', type: 'otlp' }],
            referenced_env_vars: ['REDIS_PASSWORD'],
            source: 'COMPOSER',
            status: 'VALIDATED',
            description: input.description ?? null,
            change_note: input.description ?? null,
            created_by: 'admin-1',
            created_at: '2026-12-09T02:00:00.000Z',
          },
        });
      }),
      createConfiguration: jest.fn(),
      listConfigurations: jest
        .fn()
        .mockResolvedValue({ items: [], next_cursor: null }),
      getConfiguration: jest.fn(),
      updateConfiguration: jest.fn(),
      listConfigurationRevisions: jest
        .fn()
        .mockResolvedValue({ items: [], next_cursor: null }),
      createConfigurationRevision: jest.fn(),
    };

    const rolloutPort: FleetRolloutPort = {
      getAssignment: jest.fn(),
      assignAgent: jest.fn(),
      rollbackAgent: jest.fn().mockResolvedValue({
        agent_id: agentId,
        enrollment_id: 'enroll-1',
        managed_by: 'MANUAL',
        owner_id: 'admin-1',
        desired_revision_id: revId,
        desired_hash: 'a'.repeat(64),
        state: 'PENDING',
        updated_by: 'admin-1',
        updated_at: '2026-12-09T02:05:00.000Z',
      }),
      releaseManualOwnership: jest.fn(),
      createDeployment: jest.fn().mockResolvedValue({
        deduplicated: false,
        deployment: {
          deployment_id: depId,
          revision_id: revId,
          revision_hash: 'a'.repeat(64),
          force_override: false,
          status: 'IN_PROGRESS',
          strategy: 'immediate',
          canary_percent: null,
          scheduled_at: null,
          current_wave: 0,
          total_waves: 1,
          auto_rollback: false,
          paused_reason: null,
          summary: {
            total: 1,
            queued: 0,
            dispatched: 1,
            skipped: 0,
            pending: 1,
            converged: 0,
            error: 0,
          },
          created_by: 'admin-1',
          created_at: '2026-12-09T02:01:00.000Z',
          updated_at: '2026-12-09T02:01:00.000Z',
        },
      }),
      listDeployments: jest
        .fn()
        .mockResolvedValue({ items: [], next_cursor: null }),
      getDeployment: jest.fn(),
      listDeploymentTargets: jest.fn().mockResolvedValue({
        items: [
          {
            agent_id: agentId,
            hostname: 'web-prod-01',
            state: 'DISPATCHED',
            assignment_state: 'PENDING',
            skip_reason: null,
            can_rollback: true,
            last_error: null,
            wave_index: 0,
            updated_at: '2026-12-09T02:01:00.000Z',
          },
        ],
        next_cursor: null,
      }),
      resumeDeployment: jest
        .fn()
        .mockResolvedValueOnce({
          deployment_id: depId,
          revision_id: revId,
          revision_hash: 'a'.repeat(64),
          force_override: false,
          status: 'IN_PROGRESS',
          strategy: 'rolling',
          canary_percent: null,
          scheduled_at: null,
          current_wave: 1,
          total_waves: 2,
          auto_rollback: false,
          paused_reason: null,
          summary: {
            total: 2,
            queued: 1,
            dispatched: 1,
            skipped: 0,
            pending: 1,
            converged: 0,
            error: 0,
          },
          created_by: 'admin-1',
          created_at: '2026-12-09T02:01:00.000Z',
          updated_at: '2026-12-09T02:02:00.000Z',
        })
        .mockRejectedValueOnce(
          new FleetConflictError(
            'DEPLOYMENT_NOT_PAUSED',
            'deployment is not paused',
          ),
        ),
      cancelDeployment: jest
        .fn()
        .mockResolvedValueOnce({
          deployment_id: depId,
          revision_id: revId,
          revision_hash: 'a'.repeat(64),
          force_override: false,
          status: 'CANCELLED',
          strategy: 'rolling',
          canary_percent: null,
          scheduled_at: null,
          current_wave: 1,
          total_waves: 2,
          auto_rollback: false,
          paused_reason: null,
          summary: {
            total: 2,
            queued: 0,
            dispatched: 1,
            skipped: 1,
            pending: 1,
            converged: 0,
            error: 0,
          },
          created_by: 'admin-1',
          created_at: '2026-12-09T02:01:00.000Z',
          updated_at: '2026-12-09T02:03:00.000Z',
        })
        .mockRejectedValueOnce(
          new FleetConflictError(
            'DEPLOYMENT_ALREADY_TERMINAL',
            'deployment is already in a terminal state',
          ),
        ),
      rollbackDeploymentTarget: jest.fn(),
      createPolicy: jest.fn((input) => {
        if (input.selectorCel) {
          return Promise.reject(
            new FleetBranchDeferredError(
              'COMPLEX_CEL_SELECTOR_DEFERRED',
              'CEL selector deferred',
              'BRANCH[G07-P01-ComplexCELSelector]',
            ),
          );
        }
        return Promise.resolve({
          policy: {
            policy_id: polId,
            name: input.name,
            selector: input.selector,
            priority: input.priority ?? 0,
            desired_revision_id: input.desiredRevisionId,
            enabled: input.enabled,
            created_by: 'admin-1',
            created_at: '2026-12-09T02:04:00.000Z',
            updated_at: '2026-12-09T02:04:00.000Z',
          },
          matched_agents: [agentId],
          overridden_warnings: [],
          overridden_manual_agents: [],
        });
      }),
      listPolicies: jest
        .fn()
        .mockResolvedValue({ items: [], next_cursor: null }),
      getPolicy: jest.fn(),
      updatePolicy: jest.fn(),
      deletePolicy: jest.fn().mockResolvedValue(undefined),
    };

    const opsPort: FleetOperationsPort = {
      captureSnapshot: jest.fn().mockResolvedValue({
        snapshot_id: 'snap-1',
        signal: 'traces',
        items: [{ resourceSpans: [], authorization: 'Bearer [REDACTED]' }],
        truncated: false,
        captured_at: '2026-12-09T02:02:00.000Z',
      }),
      previewProcessor: jest.fn().mockResolvedValue({
        before: [{ auth: '[REDACTED]' }],
        after: [{ auth: '[REDACTED]' }],
        warnings: [],
      }),
      getAgentDiagnostics: jest.fn().mockResolvedValue({
        agent_id: agentId,
        overall_healthy: true,
        start_time_unix_nano: '1700000001000',
        components_health: [],
        error_logs: ['token=[REDACTED]'],
        truncated: false,
        redacted: true,
        captured_at: '2026-12-09T02:02:30.000Z',
      }),
      restartCollector: jest.fn().mockResolvedValue({
        operation_id: opId,
        agent_id: agentId,
        status: 'PENDING',
        previous_start_time_unix_nano: '1700000001000',
        new_start_time_unix_nano: '0',
        requested_at: '2026-12-09T02:03:00.000Z',
      }),
      getRestartOperation: jest.fn().mockResolvedValue({
        operation_id: opId,
        agent_id: agentId,
        status: 'VERIFIED_HEALTHY',
        previous_start_time_unix_nano: '1700000001000',
        new_start_time_unix_nano: '1700000099000',
        requested_at: '2026-12-09T02:03:00.000Z',
        verified_at: '2026-12-09T02:03:04.000Z',
      }),
    };

    const runtimePort: FleetRuntimePort = {
      getAgentRuntime: jest.fn().mockResolvedValue({
        agent_id: agentId,
        live: true,
        os: 'linux',
        env: 'prod',
        host_tags: { tier: 'edge' },
        advertised_capabilities: [
          'AcceptsRemoteConfig',
          'AcceptsRestartCommand',
        ],
        available_components: {
          hash: 'comp-1',
          complete: true,
          items: [{ kind: 'receiver', type: 'otlp' }],
        },
      }),
      checkCompatibility: jest.fn().mockResolvedValue({
        compatible: true,
        reason: 'COMPATIBLE',
        missing: [],
      }),
    };

    const listAuditUseCase = new ListAuditEventsUseCase({
      list: (query: AuditEventListQuery) => {
        const filtered = persistedAuditRecords
          .filter(
            (r) =>
              !query.filters.producer || r.producer === query.filters.producer,
          )
          .filter(
            (r) =>
              !query.filters.fleetAgentId ||
              r.changes.some(
                (c) =>
                  c.field === 'agent_id' &&
                  c.after === query.filters.fleetAgentId,
              ),
          )
          .filter(
            (r) =>
              !query.filters.actorId || r.actor.id === query.filters.actorId,
          )
          .filter(
            (r) => !query.filters.action || r.action === query.filters.action,
          )
          .map((r) => ({ ...r, recordedAt: r.occurredAt }));
        return Promise.resolve({ items: filtered, nextCursor: null });
      },
      getByEventId: () => Promise.resolve(null),
    });

    const moduleRef = await Test.createTestingModule({
      imports: [ClsModule.forRoot({ global: true }), LoggerModule.forRoot()],
      controllers: [
        FleetConfigurationController,
        FleetRolloutController,
        FleetOperationsController,
        FleetRuntimeController,
        FleetOperationController,
        FleetAuditController,
      ],
      providers: [
        {
          provide: ConfigService,
          useValue: { get: () => 'test' },
        },
        {
          provide: APP_FILTER,
          useFactory: (
            logger: PinoLogger,
            cls: ClsService,
            cfg: ConfigService,
          ) => new ProblemDetailsExceptionFilter(logger, cls, cfg as never),
          inject: [PinoLogger, ClsService, ConfigService],
        },
        {
          provide: FleetConfigurationService,
          useValue: new FleetConfigurationService(configPort, auditEmitter),
        },
        {
          provide: FleetRolloutService,
          useValue: new FleetRolloutService(rolloutPort, auditEmitter),
        },
        {
          provide: FleetOperationsService,
          useValue: new FleetOperationsService(opsPort, auditEmitter),
        },
        {
          provide: FleetRuntimeService,
          useValue: new FleetRuntimeService(runtimePort, configPort),
        },
        {
          provide: ListAuditEventsUseCase,
          useValue: listAuditUseCase,
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new CoreZodValidationPipe());
    const tokenVerifier: AccessTokenVerifierPort = {
      verifyAccessToken: (token) =>
        Promise.resolve(
          token === 'operator-token'
            ? { userId: 'operator-1', sessionId: 'sess-op' }
            : token === 'technician-token'
              ? { userId: 'technician-1', sessionId: 'sess-tech' }
              : { userId: 'admin-1', sessionId: 'sess-admin' },
        ),
    };
    const sessionAccess: HumanSessionAccessPort = {
      getActivePrincipal: (userId, sessionId) => {
        const role =
          userId === 'operator-1'
            ? 'OPERATOR'
            : userId === 'technician-1'
              ? 'TECHNICIAN'
              : 'IT_ADMIN';
        return Promise.resolve({
          userId,
          role,
          status: 'ACTIVE',
          sessionId,
          mustChangePassword: false,
          username: userId,
          email: `${userId}@example.test`,
          displayName: null,
          effectivePermissions: resolveEffectivePermissions(role),
          presencePreference: 'AUTOMATIC',
        });
      },
    };
    app.useGlobalGuards(
      new HumanAccessGuard(tokenVerifier, sessionAccess, new Reflector()),
      new HumanPermissionGuard(new Reflector(), new PermissionCatalogService()),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const adminAuth = { Authorization: 'Bearer admin-token' };
  const operatorAuth = { Authorization: 'Bearer operator-token' };
  const technicianAuth = { Authorization: 'Bearer technician-token' };

  it('enforces scoped RBAC (TECHNICIAN reads, OPERATOR executes ops, rollout/config writes return 403)', async () => {
    const server = app.getHttpServer() as Server;

    await request(server)
      .get('/api/v1/fleet/revisions')
      .set(technicianAuth)
      .expect(200);
    await request(server)
      .get('/api/v1/fleet/policies')
      .set(technicianAuth)
      .expect(200);
    await request(server)
      .post(`/api/v1/fleet/agents/${agentId}/restart`)
      .set(technicianAuth)
      .set('Idempotency-Key', '00000000-0000-4000-8000-000000000030')
      .send({})
      .expect(403);
    await request(server)
      .post('/api/v1/fleet/deployments')
      .set(technicianAuth)
      .set('Idempotency-Key', '00000000-0000-4000-8000-000000000032')
      .send({ revision_id: revId, target_agent_ids: [agentId] })
      .expect(403);

    await request(server)
      .get('/api/v1/fleet/revisions')
      .set(operatorAuth)
      .expect(200);
    await request(server)
      .get('/api/v1/fleet/policies')
      .set(operatorAuth)
      .expect(200);

    await request(server)
      .post(`/api/v1/fleet/agents/${agentId}/restart`)
      .set(operatorAuth)
      .set('Idempotency-Key', '00000000-0000-4000-8000-000000000031')
      .send({})
      .expect(202);

    await request(server)
      .post(`/api/v1/fleet/agents/${agentId}/restart`)
      .set(operatorAuth)
      .set('Idempotency-Key', '00000000-0000-4000-8000-000000000033')
      .send({ upgrade_binary: true, target_version: '0.2.0' })
      .expect(403);

    await request(server)
      .post(`/api/v1/fleet/agents/${agentId}/restart`)
      .set(adminAuth)
      .set('Idempotency-Key', '00000000-0000-4000-8000-000000000034')
      .send({ upgrade_binary: true, target_version: '0.2.0' })
      .expect(202);

    await request(server)
      .get('/api/v1/fleet/audit-events')
      .set(technicianAuth)
      .expect(200);
    await request(server)
      .get('/api/v1/fleet/audit-events?export=ndjson')
      .set(technicianAuth)
      .expect(403);
    await request(server)
      .get('/api/v1/fleet/audit-events?verify_hash_chain=true')
      .set(technicianAuth)
      .expect(403);

    await request(server)
      .post('/api/v1/fleet/deployments')
      .set(operatorAuth)
      .set('Idempotency-Key', '550e8400-e29b-41d4-a716-446655440001')
      .send({ revision_id: revId, target_agent_ids: [agentId] })
      .expect(403);

    await request(server)
      .post('/api/v1/fleet/revisions')
      .set(operatorAuth)
      .send({ raw_yaml: 'receivers:\n  otlp:\n' })
      .expect(403);
  });

  it('returns RFC 7807 501 branchTag, 409 secret fallback, and 400 missing Idempotency-Key', async () => {
    const server = app.getHttpServer() as Server;

    const secretErr = await request(server)
      .post('/api/v1/fleet/revisions')
      .set(adminAuth)
      .send({ raw_yaml: `headers:\n  Authorization: Bearer ${canaryValue}\n` })
      .expect(409);
    expect(secretErr.body).toMatchObject({
      status: 409,
      code: 'SECRET_LITERAL_REJECTED',
      branchTag: 'BRANCH[G02-P04-VaultKMSSecretInjection]',
      fallback: 'USE_ENV_PLACEHOLDER',
    });

    const celErr = await request(server)
      .post('/api/v1/fleet/policies')
      .set(adminAuth)
      .send({
        name: 'cel-test',
        selector: {},
        desired_revision_id: revId,
        selector_cel: 'os == "linux"',
      })
      .expect(501);
    expect(celErr.body).toMatchObject({
      status: 501,
      code: 'COMPLEX_CEL_SELECTOR_DEFERRED',
      branchTag: 'BRANCH[G07-P01-ComplexCELSelector]',
    });

    await request(server)
      .get('/api/v1/fleet/audit-events?export=siem')
      .set(adminAuth)
      .expect(400);

    await request(server)
      .get('/api/v1/fleet/audit-events?export=ndjson')
      .set(adminAuth)
      .expect(200);

    await request(server)
      .post(`/api/v1/fleet/agents/${agentId}/restart`)
      .set(adminAuth)
      .send({})
      .expect(400);
  });

  it('executes full Compose -> Validate -> CheckCompat -> Deploy -> Ops -> Policy -> Rollback -> Audit workflow with 0 secret leaks', async () => {
    const server = app.getHttpServer() as Server;

    const composeRes = await request(server)
      .post('/api/v1/fleet/composer/compile')
      .set(adminAuth)
      .send({
        composer_json: { pipelines: {} },
        name: '  composer-base-v1  ',
        dry_run: false,
      })
      .expect(201);
    expect(composeRes.body).toMatchObject({
      name: 'composer-base-v1',
      description: null,
      source: 'COMPOSER',
      status: 'VALIDATED',
    });

    await request(server)
      .post('/api/v1/fleet/revisions')
      .set(adminAuth)
      .send({ raw_yaml: 'receivers:\n  otlp:\n', name: '   ' })
      .expect(400);

    const createUnnamedRes = await request(server)
      .post('/api/v1/fleet/revisions')
      .set(adminAuth)
      .send({ raw_yaml: 'receivers:\n  otlp:\n' })
      .expect(201);
    expect(createUnnamedRes.body).toMatchObject({
      name: null,
      description: null,
      source: 'RAW_YAML',
      status: 'VALIDATED',
    });

    const validateRes = await request(server)
      .post('/api/v1/fleet/revisions/validate')
      .set(adminAuth)
      .send({ raw_yaml: 'receivers:\n  otlp:\n' })
      .expect(200);
    expect(validateRes.body).toMatchObject({
      valid: true,
      referenced_env_vars: ['OTLP_TOKEN'],
    });

    await request(server)
      .post(`/api/v1/fleet/agents/${agentId}/compatibility-check`)
      .set(adminAuth)
      .send({ revision_id: revId })
      .expect(200);

    const depCreateRes = await request(server)
      .post('/api/v1/fleet/deployments')
      .set(adminAuth)
      .set('Idempotency-Key', '550e8400-e29b-41d4-a716-446655440010')
      .send({ revision_id: revId, target_agent_ids: [agentId] })
      .expect(202);
    expect(depCreateRes.body).not.toHaveProperty('targets');
    expect(depCreateRes.body).toMatchObject({
      total_targets: 1,
      deduplicated: false,
      canary_percent: null,
      scheduled_at: null,
      paused_reason: null,
    });

    const targetsRes = await request(server)
      .get(
        `/api/v1/fleet/deployments/${depId}/targets?limit=50&state=DISPATCHED`,
      )
      .set(adminAuth)
      .expect(200);
    expect(targetsRes.body).toMatchObject({
      items: [
        {
          agent_id: agentId,
          hostname: 'web-prod-01',
          state: 'DISPATCHED',
          assignment_state: 'PENDING',
          skip_reason: null,
          can_rollback: true,
          last_error: null,
          wave_index: 0,
        },
      ],
      pagination: { type: 'cursor', next_cursor: null },
    });

    await request(server)
      .post(`/api/v1/fleet/deployments/${depId}/resume`)
      .set(adminAuth)
      .expect(400);

    const resumeRes = await request(server)
      .post(`/api/v1/fleet/deployments/${depId}/resume`)
      .set(adminAuth)
      .set('Idempotency-Key', '00000000-0000-4000-8000-000000000020')
      .expect(202);
    expect(resumeRes.body).toMatchObject({
      status: 'IN_PROGRESS',
      current_wave: 1,
    });

    const resumeConflict = await request(server)
      .post(`/api/v1/fleet/deployments/${depId}/resume`)
      .set(adminAuth)
      .set('Idempotency-Key', '00000000-0000-4000-8000-000000000021')
      .expect(409);
    expect(resumeConflict.body).toMatchObject({
      code: 'DEPLOYMENT_NOT_PAUSED',
    });

    const cancelRes = await request(server)
      .post(`/api/v1/fleet/deployments/${depId}/cancel`)
      .set(adminAuth)
      .set('Idempotency-Key', '00000000-0000-4000-8000-000000000022')
      .expect(202);
    expect(cancelRes.body).toMatchObject({ status: 'CANCELLED' });

    const cancelConflict = await request(server)
      .post(`/api/v1/fleet/deployments/${depId}/cancel`)
      .set(adminAuth)
      .set('Idempotency-Key', '00000000-0000-4000-8000-000000000023')
      .expect(409);
    expect(cancelConflict.body).toMatchObject({
      code: 'DEPLOYMENT_ALREADY_TERMINAL',
    });

    await request(server)
      .post(`/api/v1/fleet/agents/${agentId}/snapshots`)
      .set(adminAuth)
      .send({ pipeline: 'traces', max_items: 5 })
      .expect(200);

    await request(server)
      .post('/api/v1/fleet/preview')
      .set(adminAuth)
      .send({
        signal: 'traces',
        snapshot_items: [{ resourceSpans: [] }],
        draft_processor_yaml: 'processors:\n  batch:\n',
      })
      .expect(200);

    await request(server)
      .get(`/api/v1/fleet/agents/${agentId}/diagnostics`)
      .set(adminAuth)
      .expect(200);

    const restartRes = await request(server)
      .post(`/api/v1/fleet/agents/${agentId}/restart`)
      .set(adminAuth)
      .set('Idempotency-Key', '550e8400-e29b-41d4-a716-446655440011')
      .send({})
      .expect(202);
    expect(restartRes.headers['location']).toBe(
      `/api/v1/fleet/operations/${opId}`,
    );

    const pollRes = await request(server)
      .get(`/api/v1/fleet/operations/${opId}`)
      .set(adminAuth)
      .expect(200);
    expect(pollRes.body).toMatchObject({
      operation_id: opId,
      type: 'COLLECTOR_RESTART',
      status: 'VERIFIED_HEALTHY',
    });

    await request(server)
      .post('/api/v1/fleet/policies')
      .set(adminAuth)
      .send({
        name: 'edge-prod',
        selector: { env: 'prod' },
        desired_revision_id: revId,
      })
      .expect(201);

    await request(server)
      .post(`/api/v1/fleet/agents/${agentId}/assignment/rollback`)
      .set(adminAuth)
      .set('Idempotency-Key', '550e8400-e29b-41d4-a716-446655440012')
      .send({ target_revision_id: revId })
      .expect(202);

    const bundleRes = await request(server)
      .post('/api/v1/fleet/templates/instantiate-bundle')
      .set(adminAuth)
      .send({
        items: [
          { template_id: 'redis-metrics-otlp', params: {} },
          { template_id: 'redis-logs-otlp', params: {} },
        ],
      })
      .expect(200);
    expect(bundleRes.body).toMatchObject({
      referenced_env_vars: ['REDIS_PASSWORD'],
    });

    const dryComposeRes = await request(server)
      .post('/api/v1/fleet/composer/compile')
      .set(adminAuth)
      .send({
        composer_json: { schema_version: 'v1', pipelines: [] },
        dry_run: true,
      })
      .expect(200);
    expect(dryComposeRes.body).toMatchObject({
      valid: true,
      referenced_env_vars: ['REDIS_PASSWORD'],
    });

    const agentAuditRes = await request(server)
      .get(`/api/v1/fleet/agents/${agentId}/audit-events`)
      .set(adminAuth)
      .expect(200);

    const auditBody = agentAuditRes.body as {
      items: Array<{ action: string }>;
    };
    const actions = auditBody.items.map((i) => i.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'fleet.deployment.created',
        'fleet.snapshot.captured',
        'fleet.collector.restart_requested',
        'fleet.assignment.rolled_back',
      ]),
    );
    const allActions = persistedAuditRecords.map((r) => r.action);
    expect(allActions).toEqual(
      expect.arrayContaining([
        'fleet.deployment.resumed',
        'fleet.deployment.cancelled',
      ]),
    );
    expect(JSON.stringify(persistedAuditRecords)).not.toContain(canaryValue);
  });
});

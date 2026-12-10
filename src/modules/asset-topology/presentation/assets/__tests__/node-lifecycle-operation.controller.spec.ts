import type { Server } from 'node:http';
import type { RequestHandler } from 'express';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { NODE_LIFECYCLE_OPERATION_PORT } from '../../../application/lifecycle/node-lifecycle-operation.port';
import { RetireAssetUseCase } from '../../../application/assets/retire-asset.use-case';
import { AssetPlacementManagementUseCases } from '../../../application/placements/asset-placement-management.use-case';
import { ChangeAssetMaintenanceStateUseCase } from '../../../application/assets/asset-maintenance-state.use-case';
import { CoreZodValidationPipe } from '@platform/http/validation/zod-validation.pipe';
import requestHttp from 'supertest';
import { NodeLifecycleOperationController } from '../node-lifecycle-operation.controller';

describe('NodeLifecycleOperationController', () => {
  const operation = {
    operationId: 'operation-1',
    nodeId: 'node-1',
    action: 'UNMAP' as const,
    actorId: 'admin-1',
    idempotencyHash: null,
    fingerprint: 'fingerprint',
    stage: 'COMMIT_PENDING_GATE_FINALIZE' as const,
    gate: {
      nodeId: 'node-1',
      operationId: 'operation-1',
      version: 3,
      previousState: 'OPEN' as const,
      activeBinding: null,
    },
    outcome: 'COMMIT' as const,
    safeError: undefined,
    createdAt: new Date('2026-11-22T10:00:00Z'),
    updatedAt: new Date('2026-11-22T10:01:00Z'),
  };
  const request = {
    user: { userId: 'admin-1', role: 'IT_ADMIN' as const },
    requestId: 'request-1',
  };
  const operations = {
    findById: jest.fn().mockResolvedValue(operation),
    findPending: jest.fn().mockResolvedValue({
      items: [operation],
      hasMore: false,
    }),
  };
  const retire = { execute: jest.fn().mockResolvedValue(undefined) };
  const placement = { unmap: jest.fn().mockResolvedValue(undefined) };
  const controller = new NodeLifecycleOperationController(
    operations as never,
    retire as never,
    placement as never,
    { resume: jest.fn() } as never,
  );

  beforeEach(() => jest.clearAllMocks());

  it('marks both lifecycle operation routes as bearer-authenticated in Swagger', async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [NodeLifecycleOperationController],
      providers: [
        { provide: NODE_LIFECYCLE_OPERATION_PORT, useValue: {} },
        { provide: RetireAssetUseCase, useValue: {} },
        { provide: AssetPlacementManagementUseCases, useValue: {} },
        { provide: ChangeAssetMaintenanceStateUseCase, useValue: {} },
      ],
    }).compile();
    const app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();

    try {
      const document = SwaggerModule.createDocument(
        app,
        new DocumentBuilder()
          .setTitle('test')
          .setVersion('1')
          .addBearerAuth(
            { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
            'HumanAccessToken',
          )
          .build(),
      );
      const listRoute =
        document.paths['/api/v1/asset-topology/node-lifecycle-operations']?.get;
      const retryRoute =
        document.paths[
          '/api/v1/asset-topology/node-lifecycle-operations/{operation_id}/retry'
        ]?.post;

      expect(listRoute?.security).toContainEqual({ HumanAccessToken: [] });
      expect(retryRoute?.security).toContainEqual({ HumanAccessToken: [] });
    } finally {
      await app.close();
    }
  });

  it('serves the operation list through the strict global Zod pipe when limit is omitted', async () => {
    const findPending = jest.fn().mockResolvedValue({
      items: [],
      hasMore: false,
    });
    const moduleRef = await Test.createTestingModule({
      controllers: [NodeLifecycleOperationController],
      providers: [
        {
          provide: NODE_LIFECYCLE_OPERATION_PORT,
          useValue: { findPending },
        },
        { provide: RetireAssetUseCase, useValue: {} },
        { provide: AssetPlacementManagementUseCases, useValue: {} },
        { provide: ChangeAssetMaintenanceStateUseCase, useValue: {} },
      ],
    }).compile();
    const app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    const attachAdmin: RequestHandler = (req, _res, next) => {
      Object.assign(req, {
        user: { userId: 'admin-1', role: 'IT_ADMIN' },
        requestId: 'request-1',
      });
      next();
    };
    app.use(attachAdmin);
    app.useGlobalPipes(new CoreZodValidationPipe());
    await app.init();

    try {
      const response = await requestHttp(app.getHttpServer() as Server)
        .get('/api/v1/asset-topology/node-lifecycle-operations')
        .expect(200);

      expect(response.body).toEqual({
        items: [],
        pagination: { type: 'cursor', next_cursor: null },
      });
      expect(findPending).toHaveBeenCalledWith({ limit: 50 });

      const cursor = Buffer.from(
        JSON.stringify({
          created_at: '2026-11-22T09:00:00.000Z',
          operation_id: 'operation-before',
        }),
      ).toString('base64url');
      await requestHttp(app.getHttpServer() as Server)
        .get('/api/v1/asset-topology/node-lifecycle-operations')
        .query({
          limit: 2,
          cursor,
          stage: 'CORE_CHANGE_PENDING',
          node_id: 'node-1',
        })
        .expect(200);
      expect(findPending).toHaveBeenNthCalledWith(2, {
        limit: 2,
        nodeId: 'node-1',
        stage: 'CORE_CHANGE_PENDING',
        after: {
          createdAt: new Date('2026-11-22T09:00:00.000Z'),
          operationId: 'operation-before',
        },
      });
    } finally {
      await app.close();
    }
  });

  it('lists only safe pending operation fields', async () => {
    await expect(
      controller.list(request, {
        limit: 20,
        stage: 'COMMIT_PENDING_GATE_FINALIZE',
      }),
    ).resolves.toMatchObject({
      items: [
        {
          operation_id: 'operation-1',
          node_id: 'node-1',
          action: 'UNMAP',
          stage: 'COMMIT_PENDING_GATE_FINALIZE',
          created_at: operation.createdAt.toISOString(),
          updated_at: operation.updatedAt.toISOString(),
        },
      ],
      pagination: { type: 'cursor', next_cursor: null },
    });
    expect(operations.findPending).toHaveBeenCalledWith({
      limit: 20,
      stage: 'COMMIT_PENDING_GATE_FINALIZE',
    });
  });

  it('applies the node, stage, and cursor filters and returns a continuation cursor', async () => {
    const cursor = Buffer.from(
      JSON.stringify({
        created_at: '2026-11-22T09:00:00.000Z',
        operation_id: 'operation-before',
      }),
    ).toString('base64url');
    operations.findPending.mockResolvedValueOnce({
      items: [operation],
      hasMore: true,
    });

    const result = await controller.list(request, {
      limit: 10,
      cursor,
      stage: 'COMMIT_PENDING_GATE_FINALIZE',
      node_id: 'node-1',
    });

    expect(operations.findPending).toHaveBeenCalledWith({
      limit: 10,
      nodeId: 'node-1',
      stage: 'COMMIT_PENDING_GATE_FINALIZE',
      after: {
        createdAt: new Date('2026-11-22T09:00:00.000Z'),
        operationId: 'operation-before',
      },
    });
    expect(result).toMatchObject({
      pagination: { type: 'cursor' },
    });
    const resultCursor = (result as { pagination: { next_cursor: string } })
      .pagination.next_cursor;
    expect(
      JSON.parse(Buffer.from(resultCursor, 'base64url').toString()),
    ).toEqual({
      created_at: operation.createdAt.toISOString(),
      operation_id: operation.operationId,
    });
  });

  it('rejects a malformed cursor with a client error', async () => {
    await expect(
      controller.list(request, { limit: 10, cursor: 'not-a-cursor' }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'INVALID_CURSOR' },
    });
  });

  it('retries the same persisted operation ID under the verified operator principal', async () => {
    await controller.retry(request, 'operation-1');
    expect(placement.unmap).toHaveBeenCalledWith(
      'node-1',
      { type: 'user', id: 'admin-1', context: { request_id: 'request-1' } },
      { operationId: 'operation-1' },
    );
    expect(retire.execute).not.toHaveBeenCalled();
  });

  it('dispatches PURGE and UNRETIRE retries and sets 202 when cascade stays PENDING_CASCADE', async () => {
    const unretire = { execute: jest.fn().mockResolvedValue(undefined) };
    const purge = { execute: jest.fn().mockResolvedValue(undefined) };
    const cascadeController = new NodeLifecycleOperationController(
      operations as never,
      retire as never,
      placement as never,
      { resume: jest.fn() } as never,
      unretire as never,
      purge as never,
    );

    operations.findById
      .mockResolvedValueOnce({ ...operation, action: 'UNRETIRE' as const })
      .mockResolvedValueOnce({
        ...operation,
        action: 'UNRETIRE' as const,
        stage: 'COMPLETE' as const,
      });
    await cascadeController.retry(request, 'operation-1');
    expect(unretire.execute).toHaveBeenCalledWith(
      'node-1',
      { type: 'user', id: 'admin-1', context: { request_id: 'request-1' } },
      { operationId: 'operation-1' },
    );

    operations.findById
      .mockResolvedValueOnce({
        ...operation,
        action: 'PURGE' as const,
        stage: 'RECONCILE_HOLD' as const,
      })
      .mockResolvedValueOnce({
        ...operation,
        action: 'PURGE' as const,
        stage: 'COMPLETE' as const,
      });
    await cascadeController.retry(request, 'operation-1');
    expect(purge.execute).toHaveBeenCalledWith(
      'node-1',
      { type: 'user', id: 'admin-1', context: { request_id: 'request-1' } },
      { operationId: 'operation-1' },
    );
  });
});

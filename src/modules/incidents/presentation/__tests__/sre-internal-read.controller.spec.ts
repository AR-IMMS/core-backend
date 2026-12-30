import { type INestApplication, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ClsService } from 'nestjs-cls';
import { getLoggerToken, PinoLogger } from 'nestjs-pino';
import { ZodValidationException } from 'nestjs-zod';
import request from 'supertest';
import {
  ASSET_GRAPH_QUERIES_PORT,
  ASSET_TOPOLOGY_ASSET_QUERIES_PORT,
  ASSET_TOPOLOGY_BATCH_QUERIES_PORT,
  type AssetGraphQueriesPort,
  type AssetId,
  type AssetReference,
  type AssetTopologyAssetQueries,
  type AssetTopologyBatchQueries,
  type AssetTypeId,
  type RackId,
} from '@modules/asset-topology/contracts';
import {
  ApiResponseInterceptor,
  HTTP_ROUTE_POLICY_METADATA,
} from '@platform/http/api';
import { CoreZodValidationPipe } from '@platform/http/validation/zod-validation.pipe';
import { IncidentLifecycleUseCases } from '../../application/incident-lifecycle.use-cases';
import { IncidentNotFoundError } from '../../domain/incident.errors';
import { encodeIncidentCursor } from '../incident-http.helpers';
import { SreAgentTokenGuard } from '../sre-agent-token.guard';
import { SreInternalReadController } from '../sre-internal-read.controller';

function makeAsset(overrides: Partial<AssetReference> = {}): AssetReference {
  return {
    id: 'asset-uuid-1' as AssetId,
    name: 'Chennie',
    assetTypeId: 'type-node' as AssetTypeId,
    lifecycleState: 'ACTIVE',
    agentId: 'agent-1',
    currentPlacement: {
      rackId: 'rack-01' as RackId,
      uPosition: 4,
    },
    hardware: null,
    discovery: null,
    ...overrides,
  };
}

function makeIncident(id = 'inc-001') {
  const now = new Date('2026-12-30T10:00:00.000Z');
  return {
    incidentId: id,
    title: 'High CPU on Chennie',
    status: 'OPEN' as const,
    severity: 'HIGH' as const,
    derivedSeverity: 'HIGH' as const,
    severityOverridden: false,
    siteId: 'site-1',
    roomId: 'room-1',
    rackId: 'rack-01',
    rootAssetRef: 'asset:asset-uuid-1',
    assetRefs: ['asset:asset-uuid-1'],
    recoveryObserved: false,
    ticketId: null,
    dismissReason: null,
    resolutionSummary: null,
    closureNote: null,
    openedAt: now,
    updatedAt: now,
    lastAlertAt: now,
    alerts: [],
    investigations: [],
    investigationRuns: [],
    maintenanceActivityIds: [],
  };
}

describe('SreInternalReadController', () => {
  const listIncidents = jest.fn();
  const getIncidentDetail = jest.fn();
  const lifecycle = {
    listIncidents,
    getIncidentDetail,
  } as unknown as jest.Mocked<IncidentLifecycleUseCases>;

  const getAsset = jest.fn();
  const assetQueries = {
    getAsset,
  } as unknown as jest.Mocked<AssetTopologyAssetQueries>;

  const searchAssetIdsByName = jest.fn<
    Promise<readonly string[]>,
    [string, number?]
  >();
  const getAssets = jest.fn();
  const assetBatchQueries = {
    getAssets,
    searchAssetIdsByName,
  } as unknown as jest.Mocked<AssetTopologyBatchQueries>;

  const resolveAndComputeBlastRadius = jest.fn();
  const assetGraphQueries = {
    resolveAndComputeBlastRadius,
  } as unknown as jest.Mocked<AssetGraphQueriesPort>;

  const controller = new SreInternalReadController(
    lifecycle,
    assetQueries,
    assetBatchQueries,
    assetGraphQueries,
  );

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('protects class with @PublicRoute() and SreAgentTokenGuard', () => {
    const policy: unknown = new Reflector().get(
      HTTP_ROUTE_POLICY_METADATA,
      SreInternalReadController,
    );
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      SreInternalReadController,
    ) as unknown[];

    expect(policy).toEqual({ kind: 'public' });
    expect(guards).toContain(SreAgentTokenGuard);
  });

  it('lists incidents forwarding asset_ref, cursor, from date, status, and returning next_cursor', async () => {
    const nextCursor = {
      sort: 'opened_at_desc' as const,
      incidentId: 'inc-42',
      timestamp: new Date('2026-12-30T10:00:00.000Z'),
    };
    listIncidents.mockResolvedValue({
      incidents: [makeIncident('inc-42')],
      nextCursor,
      nextCursorIncidentId: 'inc-42',
    });

    const inputCursor = encodeIncidentCursor({
      sort: 'opened_at_desc',
      incidentId: 'inc-50',
      timestamp: new Date('2026-12-30T11:00:00.000Z'),
    });

    const res = await controller.listIncidents({
      cursor: inputCursor,
      asset_ref: 'asset:asset-uuid-1',
      status: 'OPEN',
      from: '2026-11-30T00:00:00Z',
      page_size: 15,
      sort: 'opened_at_desc',
    } as never);

    expect(listIncidents).toHaveBeenCalledWith(
      expect.objectContaining({
        cursor: {
          sort: 'opened_at_desc',
          incidentId: 'inc-50',
          timestamp: new Date('2026-12-30T11:00:00.000Z'),
        },
        assetRef: 'asset:asset-uuid-1',
        status: 'OPEN',
        from: new Date('2026-11-30T00:00:00Z'),
        pageSize: 15,
        sort: 'opened_at_desc',
      }),
    );
    expect(res.items).toHaveLength(1);
    expect(res.items[0].incident_id).toBe('inc-42');
    expect(res.pagination.type).toBe('cursor');
    if (res.pagination.type === 'cursor') {
      expect(res.pagination.next_cursor).toBe(encodeIncidentCursor(nextCursor));
    }
  });

  it('gets incident detail and maps IncidentNotFoundError to 404', async () => {
    getIncidentDetail.mockResolvedValueOnce({
      incident: makeIncident('inc-99'),
      blastRadiusAssetRefs: ['asset:asset-uuid-1'],
    });

    const detail = await controller.getIncidentDetail({
      incident_id: 'inc-99',
    });
    expect(detail.incident_id).toBe('inc-99');
    expect(detail.blast_radius_asset_refs).toEqual(['asset:asset-uuid-1']);

    getIncidentDetail.mockRejectedValueOnce(
      new IncidentNotFoundError('missing'),
    );
    await expect(
      controller.getIncidentDetail({ incident_id: 'inc-missing' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('searches assets by name and returns canonical asset_ref', async () => {
    searchAssetIdsByName.mockResolvedValueOnce(['asset-uuid-1']);
    getAssets.mockResolvedValueOnce([makeAsset()]);

    const res = await controller.searchAssets({ search: 'Chennie', limit: 5 });
    expect(searchAssetIdsByName).toHaveBeenCalledWith('Chennie', 5);
    expect(res.items).toEqual([
      expect.objectContaining({
        id: 'asset-uuid-1',
        asset_ref: 'asset:asset-uuid-1',
        name: 'Chennie',
        lifecycle_state: 'ACTIVE',
      }),
    ]);

    searchAssetIdsByName.mockResolvedValueOnce([]);
    const empty = await controller.searchAssets({
      search: 'Nobody',
      limit: 10,
    });
    expect(empty).toEqual({ items: [] });
  });

  it('gets asset by ID, falls back to exact name, and throws 404/400 properly', async () => {
    getAsset.mockResolvedValueOnce(makeAsset());
    const direct = await controller.getAsset({ asset_id: 'asset-uuid-1' });
    expect(direct.asset_ref).toBe('asset:asset-uuid-1');

    getAsset.mockResolvedValueOnce(null);
    searchAssetIdsByName.mockResolvedValueOnce(['asset-uuid-1']);
    getAssets.mockResolvedValueOnce([makeAsset()]);
    const byName = await controller.getAsset({ asset_id: 'chennie' });
    expect(byName.id).toBe('asset-uuid-1');

    getAsset.mockResolvedValueOnce(null);
    searchAssetIdsByName.mockResolvedValueOnce([]);
    await expect(
      controller.getAsset({ asset_id: 'unknown' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      controller.getAsset({ asset_id: '   ' }),
    ).rejects.toBeInstanceOf(ZodValidationException);
  });

  it('delegates blast radius to single-scan resolveAndComputeBlastRadius', async () => {
    const sampleBlast = {
      root_asset_ref: 'rack:rack-hcm-a01' as const,
      graph_version: 'v1',
      max_depth: 3,
      impacted: [],
    };
    resolveAndComputeBlastRadius.mockResolvedValueOnce(sampleBlast);
    const result = await controller.getBlastRadius({
      asset_ref: 'rack:rack-hcm-a01',
      depth: 3,
    });
    expect(result).toEqual(sampleBlast);
    expect(resolveAndComputeBlastRadius).toHaveBeenCalledWith(
      'rack:rack-hcm-a01',
      3,
    );

    resolveAndComputeBlastRadius.mockResolvedValueOnce(null);
    await expect(
      controller.getBlastRadius({ asset_ref: 'ghost', depth: 2 }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('SreInternalReadController HTTP pipeline', () => {
  const TOKEN = 'sre-http-pipeline-secret-token';
  let app: INestApplication;
  const listIncidents = jest.fn();
  const getIncidentDetail = jest.fn();
  const getAsset = jest.fn();
  const getAssets = jest.fn();
  const searchAssetIdsByName = jest.fn();
  const resolveAndComputeBlastRadius = jest.fn();

  beforeAll(async () => {
    const mockLogger = {
      logger: { isLevelEnabled: () => false },
      debug: jest.fn(),
    } as unknown as PinoLogger;
    const mockCls = {
      getId: () => 'req-test-1',
    } as unknown as ClsService;

    const moduleRef = await Test.createTestingModule({
      controllers: [SreInternalReadController],
      providers: [
        SreAgentTokenGuard,
        ApiResponseInterceptor,
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              key === 'MONITORING_SRE_AGENT_TOKEN' ? `  ${TOKEN}\n` : undefined,
          },
        },
        { provide: ClsService, useValue: mockCls },
        {
          provide: getLoggerToken(ApiResponseInterceptor.name),
          useValue: mockLogger,
        },
        {
          provide: IncidentLifecycleUseCases,
          useValue: { listIncidents, getIncidentDetail },
        },
        {
          provide: ASSET_TOPOLOGY_ASSET_QUERIES_PORT,
          useValue: { getAsset },
        },
        {
          provide: ASSET_TOPOLOGY_BATCH_QUERIES_PORT,
          useValue: { getAssets, searchAssetIdsByName },
        },
        {
          provide: ASSET_GRAPH_QUERIES_PORT,
          useValue: { resolveAndComputeBlastRadius },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new CoreZodValidationPipe());
    app.useGlobalInterceptors(app.get(ApiResponseInterceptor));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('rejects missing or invalid bearer tokens with 401', async () => {
    const server = app.getHttpServer() as Parameters<typeof request>[0];
    await request(server).get('/api/v1/internal/sre/incidents').expect(401);
    await request(server)
      .get('/api/v1/internal/sre/incidents')
      .set('Authorization', 'Bearer wrong-token')
      .expect(401);
  });

  it('validates DTOs, trims configured token, and returns paginated cursor envelope', async () => {
    const server = app.getHttpServer() as Parameters<typeof request>[0];
    const nextCursorObj = {
      sort: 'incident_id_asc' as const,
      incidentId: 'inc-001',
    };
    listIncidents.mockResolvedValueOnce({
      incidents: [makeIncident('inc-001')],
      nextCursor: nextCursorObj,
      nextCursorIncidentId: 'inc-001',
    });

    const okRes = await request(server)
      .get('/api/v1/internal/sre/incidents?page_size=1')
      .set('Authorization', `Bearer ${TOKEN}`)
      .expect(200);

    const okBody = okRes.body as {
      data: Array<{ incident_id: string }>;
      pagination: { type: string; next_cursor: string | null };
    };
    expect(okBody.data).toHaveLength(1);
    expect(okBody.data[0].incident_id).toBe('inc-001');
    expect(okBody.pagination.type).toBe('cursor');
    expect(okBody.pagination.next_cursor).toBe(
      encodeIncidentCursor(nextCursorObj),
    );

    const validCursor = okBody.pagination.next_cursor!;
    listIncidents.mockResolvedValueOnce({
      incidents: [makeIncident('inc-002')],
      nextCursor: null,
      nextCursorIncidentId: null,
    });
    await request(server)
      .get(
        `/api/v1/internal/sre/incidents?cursor=${encodeURIComponent(validCursor)}`,
      )
      .set('Authorization', `Bearer ${TOKEN}`)
      .expect(200);
    expect(listIncidents).toHaveBeenLastCalledWith(
      expect.objectContaining({
        afterIncidentId: 'inc-001',
        cursor: { sort: 'incident_id_asc', incidentId: 'inc-001' },
      }),
    );

    await request(server)
      .get('/api/v1/internal/sre/incidents?cursor=not-valid')
      .set('Authorization', `Bearer ${TOKEN}`)
      .expect(400);
  });

  it('validates blast-radius query params and returns 200 for rack ref', async () => {
    const server = app.getHttpServer() as Parameters<typeof request>[0];
    await request(server)
      .get('/api/v1/internal/sre/asset-graph/blast-radius')
      .set('Authorization', `Bearer ${TOKEN}`)
      .expect(400);

    resolveAndComputeBlastRadius.mockResolvedValueOnce({
      root_asset_ref: 'rack:rack-hcm-a01',
      graph_version: 'v1',
      max_depth: 2,
      impacted: [],
    });
    const res = await request(server)
      .get(
        '/api/v1/internal/sre/asset-graph/blast-radius?asset_ref=rack:rack-hcm-a01',
      )
      .set('Authorization', `Bearer ${TOKEN}`)
      .expect(200);

    const body = res.body as {
      data: { root_asset_ref: string; max_depth: number };
    };
    expect(body.data.root_asset_ref).toBe('rack:rack-hcm-a01');
    expect(body.data.max_depth).toBe(2);
  });
});

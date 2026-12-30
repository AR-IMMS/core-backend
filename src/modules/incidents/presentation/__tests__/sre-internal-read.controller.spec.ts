import { NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { ZodValidationException } from 'nestjs-zod';
import type {
  AssetGraphQueriesPort,
  AssetId,
  AssetReference,
  AssetTopologyAssetQueries,
  AssetTopologyBatchQueries,
  AssetTypeId,
  RackId,
} from '@modules/asset-topology/contracts';
import { HTTP_ROUTE_POLICY_METADATA } from '@platform/http/api';
import { IncidentLifecycleUseCases } from '../../application/incident-lifecycle.use-cases';
import { IncidentNotFoundError } from '../../domain/incident.errors';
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

  const computeBlastRadius = jest.fn();
  const resolveTelemetryTarget = jest.fn();
  const assetGraphQueries = {
    computeBlastRadius,
    resolveTelemetryTarget,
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

  it('lists incidents forwarding asset_ref, from date, status, and page_size', async () => {
    listIncidents.mockResolvedValue({
      incidents: [makeIncident('inc-42')],
      nextCursor: null,
      nextCursorIncidentId: null,
    });

    const res = await controller.listIncidents({
      asset_ref: 'asset:asset-uuid-1',
      status: 'OPEN',
      from: '2026-11-30T00:00:00Z',
      page_size: 15,
      sort: 'opened_at_desc',
    } as never);

    expect(listIncidents).toHaveBeenCalledWith(
      expect.objectContaining({
        assetRef: 'asset:asset-uuid-1',
        status: 'OPEN',
        from: new Date('2026-11-30T00:00:00Z'),
        pageSize: 15,
        sort: 'opened_at_desc',
      }),
    );
    expect(res.items).toHaveLength(1);
    expect(res.items[0].incident_id).toBe('inc-42');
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

  it('computes blast radius directly, via resolveTelemetryTarget, and via name fallback', async () => {
    const sampleBlast = {
      root_asset_ref: 'asset:asset-uuid-1' as const,
      graph_version: 'v1',
      max_depth: 2,
      impacted: [],
    };
    computeBlastRadius.mockResolvedValueOnce(sampleBlast);
    const direct = await controller.getBlastRadius({
      asset_ref: 'asset:asset-uuid-1',
      depth: 2,
    });
    expect(direct).toEqual(sampleBlast);

    resolveTelemetryTarget.mockResolvedValueOnce({
      link_status: 'LINKED',
      asset_ref: 'asset:asset-uuid-1',
      graph_version: 'v1',
      match_reason: 'asset_hostname_or_label',
    });
    computeBlastRadius.mockResolvedValueOnce(sampleBlast);
    const resolved = await controller.getBlastRadius({
      asset_ref: 'node:Chennie',
      depth: 2,
    });
    expect(resolved).toEqual(sampleBlast);

    resolveTelemetryTarget.mockResolvedValueOnce({
      link_status: 'UNRESOLVED',
      asset_ref: null,
      graph_version: 'v1',
      match_reason: null,
    });
    searchAssetIdsByName.mockResolvedValueOnce(['asset-uuid-1']);
    getAssets.mockResolvedValueOnce([makeAsset()]);
    computeBlastRadius.mockResolvedValueOnce(sampleBlast);
    const fallback = await controller.getBlastRadius({
      asset_ref: 'Chennie',
      depth: 3,
    });
    expect(fallback).toEqual(sampleBlast);
    expect(computeBlastRadius).toHaveBeenLastCalledWith(
      'asset:asset-uuid-1',
      3,
    );

    resolveTelemetryTarget.mockResolvedValueOnce({
      link_status: 'UNRESOLVED',
      asset_ref: null,
      graph_version: 'v1',
      match_reason: null,
    });
    searchAssetIdsByName.mockResolvedValueOnce([]);
    await expect(
      controller.getBlastRadius({ asset_ref: 'ghost', depth: 2 }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

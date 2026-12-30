import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import {
  ASSET_GRAPH_QUERIES_PORT,
  ASSET_TOPOLOGY_ASSET_QUERIES_PORT,
  ASSET_TOPOLOGY_BATCH_QUERIES_PORT,
  type AssetGraphQueriesPort,
  type AssetId,
  type AssetRef,
  type AssetReference,
  type AssetTopologyAssetQueries,
  type AssetTopologyBatchQueries,
} from '@modules/asset-topology/contracts';
import { PublicRoute } from '@platform/http/api';
import { createPaginatedResult } from '@platform/http/api/pagination/paginated-result';
import { IncidentLifecycleUseCases } from '../application/incident-lifecycle.use-cases';
import {
  serializeIncidentDetail,
  serializeIncidentSummary,
} from '../application/incident-serializer';
import {
  IncidentNotFoundError,
  IncidentValidationError,
} from '../domain/incident.errors';
import {
  IncidentParamsDto,
  incidentParamsSchema,
  ListIncidentsQueryDto,
  listIncidentsQuerySchema,
  parseIncidentRequest,
} from './incidents.schemas';
import { SreAgentTokenGuard } from './sre-agent-token.guard';

const CANONICAL_ASSET_REF_RE = /^(site|room|rack|asset|workload):.+$/;

const searchAssetsQuerySchema = z.strictObject({
  search: z.string().trim().min(1).max(120),
  limit: z.coerce.number().int().min(1).max(20).default(10),
});

class SearchAssetsQueryDto extends createZodDto(searchAssetsQuerySchema) {}

const assetIdParamsSchema = z.strictObject({
  asset_id: z.string().trim().min(1).max(128),
});

class AssetIdParamsDto extends createZodDto(assetIdParamsSchema) {}

const blastRadiusQuerySchema = z.strictObject({
  asset_ref: z.string().trim().min(1).max(256),
  depth: z.coerce.number().int().min(1).max(6).default(2),
});

class BlastRadiusQueryDto extends createZodDto(blastRadiusQuerySchema) {}

/**
 * Strictly read-only internal endpoints for the AI SRE Agent (BR-09).
 * Authenticated via ``MONITORING_SRE_AGENT_TOKEN`` (fail-closed) without
 * altering RBAC policies on public human-facing controllers.
 */
@ApiTags('Internal SRE')
@ApiUnauthorizedResponse({
  description: 'SRE Agent service token is missing or invalid.',
})
@PublicRoute()
@UseGuards(SreAgentTokenGuard)
@Controller('internal/sre')
export class SreInternalReadController {
  constructor(
    private readonly lifecycle: IncidentLifecycleUseCases,
    @Inject(ASSET_TOPOLOGY_ASSET_QUERIES_PORT)
    private readonly assetQueries: AssetTopologyAssetQueries,
    @Inject(ASSET_TOPOLOGY_BATCH_QUERIES_PORT)
    private readonly assetBatchQueries: AssetTopologyBatchQueries,
    @Inject(ASSET_GRAPH_QUERIES_PORT)
    private readonly assetGraphQueries: AssetGraphQueriesPort,
  ) {}

  @Get('incidents')
  @ApiOperation({
    summary: 'Internal read-only Incident list for SRE Agent',
  })
  @ApiOkResponse({ description: 'Filtered Incidents for SRE investigation.' })
  @ApiBadRequestResponse({ description: 'Invalid query parameters.' })
  async listIncidents(@Query() rawQuery: ListIncidentsQueryDto) {
    const query = parseIncidentRequest(
      listIncidentsQuerySchema,
      rawQuery,
      'Invalid Incident list query',
    );
    const page = await this.lifecycle.listIncidents({
      pageSize: query.page_size,
      status: query.status,
      severity: query.severity,
      siteId: query.site_id,
      roomId: query.room_id,
      rackId: query.rack_id,
      assetRef: query.asset_ref,
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
      search: query.search,
      sort: query.sort,
    });
    return createPaginatedResult(page.incidents.map(serializeIncidentSummary), {
      type: 'cursor',
      next_cursor: null,
    });
  }

  @Get('incidents/:incident_id')
  @ApiOperation({
    summary: 'Internal read-only Incident detail for SRE Agent',
  })
  @ApiOkResponse({ description: 'Incident detail.' })
  @ApiNotFoundResponse({ description: 'Incident was not found.' })
  async getIncidentDetail(@Param() rawParams: IncidentParamsDto) {
    const params = parseIncidentRequest(
      incidentParamsSchema,
      rawParams,
      'Invalid incident_id parameter',
    );
    try {
      const detail = await this.lifecycle.getIncidentDetail(params.incident_id);
      return serializeIncidentDetail(
        detail.incident,
        detail.blastRadiusAssetRefs,
      );
    } catch (error) {
      if (error instanceof IncidentNotFoundError) {
        throw new NotFoundException({ message: error.message });
      }
      if (error instanceof IncidentValidationError) {
        throw new BadRequestException({ message: error.message });
      }
      throw error;
    }
  }

  @Get('assets')
  @ApiOperation({
    summary: 'Internal read-only Asset search by name for SRE Agent',
  })
  @ApiOkResponse({ description: 'Matching canonical Assets.' })
  @ApiBadRequestResponse({ description: 'Invalid search query.' })
  async searchAssets(@Query() rawQuery: SearchAssetsQueryDto) {
    const query = parseIncidentRequest(
      searchAssetsQuerySchema,
      rawQuery,
      'Invalid Asset search query',
    );
    const ids =
      (await this.assetBatchQueries.searchAssetIdsByName?.(
        query.search,
        query.limit,
      )) ?? [];
    if (ids.length === 0) {
      return { items: [] };
    }
    const assets = await this.assetBatchQueries.getAssets(ids as AssetId[]);
    return { items: assets.map(serializeInternalAsset) };
  }

  @Get('assets/:asset_id')
  @ApiOperation({
    summary: 'Internal read-only Asset lookup by ID or name for SRE Agent',
  })
  @ApiOkResponse({ description: 'Canonical Asset details.' })
  @ApiNotFoundResponse({ description: 'Asset was not found.' })
  async getAsset(@Param() rawParams: AssetIdParamsDto) {
    const params = parseIncidentRequest(
      assetIdParamsSchema,
      rawParams,
      'Invalid asset_id parameter',
    );
    const assetId = params.asset_id;

    let asset = await this.assetQueries.getAsset(assetId as AssetId);
    if (!asset && this.assetBatchQueries.searchAssetIdsByName) {
      asset = await this.findAssetByNameFallback(assetId);
    }
    if (!asset) {
      throw new NotFoundException('Asset was not found');
    }
    return serializeInternalAsset(asset);
  }

  @Get('asset-graph/blast-radius')
  @ApiOperation({
    summary: 'Internal read-only blast radius query for SRE Agent',
  })
  @ApiOkResponse({ description: 'Impacted nodes within BFS depth.' })
  @ApiNotFoundResponse({ description: 'Graph node was not found.' })
  async getBlastRadius(@Query() rawQuery: BlastRadiusQueryDto) {
    const query = parseIncidentRequest(
      blastRadiusQuerySchema,
      rawQuery,
      'Invalid blast-radius query',
    );

    let result = CANONICAL_ASSET_REF_RE.test(query.asset_ref)
      ? await this.assetGraphQueries.computeBlastRadius(
          query.asset_ref as AssetRef,
          query.depth,
        )
      : null;

    const candidate = query.asset_ref.startsWith('node:')
      ? query.asset_ref.slice('node:'.length).trim()
      : query.asset_ref;

    if (!result && candidate) {
      const resolved = await this.assetGraphQueries.resolveTelemetryTarget({
        asset_ref: query.asset_ref,
        node_id: candidate,
        host_name: candidate,
      });
      if (resolved.link_status === 'LINKED' && resolved.asset_ref) {
        result = await this.assetGraphQueries.computeBlastRadius(
          resolved.asset_ref,
          query.depth,
        );
      }
    }

    if (!result && candidate && this.assetBatchQueries.searchAssetIdsByName) {
      const matched = await this.findAssetByNameFallback(candidate);
      if (matched) {
        result = await this.assetGraphQueries.computeBlastRadius(
          `asset:${matched.id}` as AssetRef,
          query.depth,
        );
      }
    }

    if (!result) {
      throw new NotFoundException(
        `Asset Graph node "${query.asset_ref}" was not found`,
      );
    }
    return result;
  }

  private async findAssetByNameFallback(
    name: string,
  ): Promise<AssetReference | null> {
    const ids =
      (await this.assetBatchQueries.searchAssetIdsByName?.(name, 5)) ?? [];
    if (ids.length === 0) {
      return null;
    }
    const assets = await this.assetBatchQueries.getAssets(ids as AssetId[]);
    const targetLower = name.toLowerCase();
    const exact = assets.find(
      (item) => item.name.toLowerCase() === targetLower,
    );
    if (exact) {
      return exact;
    }
    return assets.length === 1 ? assets[0] : null;
  }
}

function serializeInternalAsset(asset: AssetReference) {
  return {
    id: asset.id,
    asset_ref: `asset:${asset.id}` as const,
    name: asset.name,
    asset_type_id: asset.assetTypeId,
    lifecycle_state: asset.lifecycleState,
    agent_id: asset.agentId ?? null,
    current_placement: asset.currentPlacement
      ? {
          rack_id: asset.currentPlacement.rackId,
          u_position: asset.currentPlacement.uPosition,
        }
      : null,
    hardware: asset.hardware ?? null,
    discovery: asset.discovery ?? null,
  };
}

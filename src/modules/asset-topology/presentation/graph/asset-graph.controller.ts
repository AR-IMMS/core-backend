import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  CurrentHumanPrincipal,
  RequirePermissions,
  type AuthenticatedHumanContext,
} from '@modules/iam';
import type { AssetRef } from '../../contracts/asset-graph.contract';
import {
  AssetGraphNodeNotFoundError,
  AssetGraphRelationConflictError,
  AssetGraphRelationNotFoundError,
  AssetGraphValidationError,
} from '../../application/graph/asset-graph.errors';
import { AssetGraphService } from '../../application/graph/asset-graph.service';
import {
  BlastRadiusParamsDto,
  BlastRadiusQueryDto,
  blastRadiusParamsSchema,
  blastRadiusQuerySchema,
  CreateGraphRelationRequestDto,
  createGraphRelationSchema,
  DeleteGraphRelationParamsDto,
  deleteGraphRelationParamsSchema,
  GetAssetGraphQueryDto,
  getAssetGraphQuerySchema,
  parseGraphRequest,
} from './asset-graph.schemas';

@ApiTags('Asset Graph')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@Controller('asset-graph')
export class AssetGraphController {
  constructor(private readonly graphService: AssetGraphService) {}

  @Get()
  @RequirePermissions('asset:read')
  @ApiOperation({
    summary: 'Export full Asset Graph snapshot (nodes, edges, graph_version)',
  })
  @ApiQuery({ name: 'site_id', required: false, type: String })
  @ApiOkResponse({ description: 'Deterministic Asset Graph snapshot.' })
  async getGraph(@Query() rawQuery: GetAssetGraphQueryDto) {
    const query = parseGraphRequest(
      getAssetGraphQuerySchema,
      rawQuery,
      'Invalid Asset Graph query',
    );
    return this.graphService.getSnapshot({ site_id: query.site_id });
  }

  @Get('assets/:asset_ref/blast-radius')
  @RequirePermissions('asset:read')
  @ApiOperation({
    summary: 'Compute downstream blast radius for a graph node',
  })
  @ApiParam({
    name: 'asset_ref',
    description: 'Node reference (e.g. asset:pdu-rack-a1)',
  })
  @ApiQuery({
    name: 'depth',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 6, default: 2 },
  })
  @ApiOkResponse({ description: 'Impacted nodes within BFS depth.' })
  @ApiNotFoundResponse({ description: 'Graph node was not found.' })
  async getBlastRadius(
    @Param() rawParams: BlastRadiusParamsDto,
    @Query() rawQuery: BlastRadiusQueryDto,
  ) {
    const params = parseGraphRequest(
      blastRadiusParamsSchema,
      rawParams,
      'Invalid asset_ref parameter',
    );
    const query = parseGraphRequest(
      blastRadiusQuerySchema,
      rawQuery,
      'Invalid blast-radius query',
    );
    const result = await this.graphService.computeBlastRadius(
      params.asset_ref as AssetRef,
      query.depth,
    );
    if (!result) {
      throw new NotFoundException(
        `Asset Graph node "${params.asset_ref}" was not found`,
      );
    }
    return result;
  }

  @Post('relations')
  @RequirePermissions('asset:manage')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create an explicit dependency edge in the Asset Graph',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Optional idempotency key for relation creation',
  })
  @ApiCreatedResponse({ description: 'Explicit relation created.' })
  @ApiBadRequestResponse({ description: 'Invalid relation request.' })
  @ApiNotFoundResponse({ description: 'Referenced graph node not found.' })
  @ApiConflictResponse({ description: 'Duplicate relation already exists.' })
  async createRelation(
    @Body() rawBody: CreateGraphRelationRequestDto,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { readonly id?: string; readonly requestId?: string },
  ) {
    const body = parseGraphRequest(
      createGraphRelationSchema,
      rawBody,
      'Invalid Asset Graph relation payload',
    );
    const idempotencyKey = idempotencyKeyHeader?.trim() || undefined;
    try {
      const relation = await this.graphService.createRelation(
        {
          srcRef: body.src_asset_ref as AssetRef,
          dstRef: body.dst_asset_ref as AssetRef,
          kind: body.kind,
          weight: body.weight,
          idempotencyKey,
        },
        this.actor(principal, request),
      );
      return {
        id: relation.id,
        src_asset_ref: relation.srcRef,
        dst_asset_ref: relation.dstRef,
        kind: relation.kind,
        weight: relation.weight,
        created_at: relation.createdAt.toISOString(),
      };
    } catch (error) {
      if (error instanceof AssetGraphValidationError) {
        throw new BadRequestException({ message: error.message });
      }
      if (error instanceof AssetGraphNodeNotFoundError) {
        throw new NotFoundException({ message: error.message });
      }
      if (error instanceof AssetGraphRelationConflictError) {
        throw new ConflictException({ message: error.message });
      }
      throw error;
    }
  }

  @Delete('relations/:relation_id')
  @RequirePermissions('asset:manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Delete an explicit dependency edge from the Asset Graph',
  })
  @ApiOkResponse({ description: 'Explicit relation deleted.' })
  @ApiNotFoundResponse({ description: 'Explicit relation not found.' })
  async deleteRelation(
    @Param() rawParams: DeleteGraphRelationParamsDto,
    @CurrentHumanPrincipal() principal: AuthenticatedHumanContext,
    @Req() request: { readonly id?: string; readonly requestId?: string },
  ) {
    const params = parseGraphRequest(
      deleteGraphRelationParamsSchema,
      rawParams,
      'Invalid relation_id parameter',
    );
    try {
      const deleted = await this.graphService.deleteRelation(
        params.relation_id,
        this.actor(principal, request),
      );
      return {
        deleted: true,
        id: deleted.id,
      };
    } catch (error) {
      if (error instanceof AssetGraphRelationNotFoundError) {
        throw new NotFoundException({ message: error.message });
      }
      throw error;
    }
  }

  private actor(
    principal: AuthenticatedHumanContext,
    request: { readonly id?: string; readonly requestId?: string },
  ) {
    const requestId =
      request.requestId ??
      (typeof request.id === 'string' ? request.id : undefined);
    return {
      type: 'user',
      id: principal.userId,
      context: requestId ? { request_id: requestId } : undefined,
    };
  }
}

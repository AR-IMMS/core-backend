import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { RequirePermissions } from '@modules/iam';
import { ListAssetModelsUseCase } from '../../application/assets/asset-query.use-case';
import {
  AssetModelListQueryDto,
  assetModelListQuerySchema,
  parseAssetRequest,
} from './asset-registry.schemas';
import { assetTypeCodeFromId, assetTypeIdFromCode } from './asset-type-code';

@ApiTags('Asset Registry')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@Controller('asset-topology/asset-models')
export class AssetModelReadController {
  constructor(private readonly listModels: ListAssetModelsUseCase) {}

  @Get()
  @RequirePermissions('asset:read')
  @ApiOperation({ summary: 'List read-only Asset Model catalog entries' })
  @ApiQuery({
    name: 'asset_type',
    required: false,
    enum: ['NODE', 'PDU', 'COOLING'],
    description: 'Filter Models by Asset Type. Omission lists all Models.',
  })
  @ApiOkResponse({
    description: 'Asset Model catalog entries in stable ID order.',
  })
  async list(@Query() rawQuery: AssetModelListQueryDto) {
    const query = parseAssetRequest(
      assetModelListQuerySchema,
      rawQuery,
      'Invalid Asset Model list query',
    );
    const models = await this.listModels.execute(
      query.asset_type ? assetTypeIdFromCode(query.asset_type) : undefined,
    );
    return models.map((model) => ({
      id: model.id,
      asset_type: assetTypeCodeFromId(model.assetTypeId),
      name: model.name,
    }));
  }
}

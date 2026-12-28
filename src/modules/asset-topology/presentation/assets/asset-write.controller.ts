import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  HttpCode,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { DomainError } from '../../domain/shared/domain-error';
import {
  AssetReferenceNotFoundError,
  RegisterAssetUseCase,
} from '../../application/assets/asset-registration.use-case';
import { UpdateAssetUseCase } from '../../application/assets/asset-update.use-case';
import { RetireAssetUseCase } from '../../application/assets/retire-asset.use-case';
import { UnretireAssetUseCase } from '../../application/assets/unretire-asset.use-case';
import { AssetRetirementConflictError } from '../../application/assets/asset-retirement.errors';
import { GetAssetUseCase } from '../../application/assets/asset-query.use-case';
import {
  AssetMaintenanceLockedConflictError,
  ChangeAssetMaintenanceStateUseCase,
} from '../../application/assets/asset-maintenance-state.use-case';
import { RequirePermissions } from '@modules/iam';
import {
  AssetParamsDto,
  ChangeAssetMaintenanceStateDto,
  RegisterAssetRequestDto,
  UpdateAssetRequestDto,
  assetParamsSchema,
  changeAssetMaintenanceStateSchema,
  parseAssetRequest,
  registerAssetSchema,
  updateAssetSchema,
} from './asset-registry.schemas';
import { requireAssetAdmin, type AssetHttpRequest } from './asset-http-support';
import { QrMappingConflictError } from '../../application/qr/qr-mapping.errors';
import { serializeAsset } from './asset-serializer';
import { assetTypeIdFromCode } from './asset-type-code';
import {
  PurgeAssetUseCase,
  AssetPurgeConflictError,
} from '../../application/assets/purge-asset.use-case';

@ApiTags('Asset Registry')
@ApiBearerAuth('HumanAccessToken')
@ApiUnauthorizedResponse({ description: 'Access token is missing or invalid.' })
@Controller('asset-topology/assets')
export class AssetWriteController {
  constructor(
    private readonly registerAsset: RegisterAssetUseCase,
    private readonly updateAsset: UpdateAssetUseCase,
    private readonly getAsset: GetAssetUseCase,
    private readonly retireAsset: RetireAssetUseCase,
    private readonly unretireAsset: UnretireAssetUseCase,
    private readonly purgeAsset: PurgeAssetUseCase,
    @Optional()
    private readonly changeMaintenanceState?: ChangeAssetMaintenanceStateUseCase,
  ) {}

  @Post()
  @RequirePermissions('asset:manage')
  @ApiOperation({ summary: 'Register a physical Asset' })
  @ApiCreatedResponse({ description: 'Asset registered.' })
  @ApiBadRequestResponse({ description: 'The Asset request is invalid.' })
  @ApiNotFoundResponse({ description: 'Asset model was not found.' })
  @ApiConflictResponse({ description: 'Manufacturer serial number conflict.' })
  create(
    @Req() request: AssetHttpRequest,
    @Body() rawBody: RegisterAssetRequestDto,
  ) {
    return this.execute(async () => {
      const actor = requireAssetAdmin(request);
      const input = parseAssetRequest(
        registerAssetSchema,
        rawBody,
        'Invalid Asset registration request',
      );
      const asset = await this.registerAsset.execute(
        {
          name: input.name,
          assetTypeId: assetTypeIdFromCode(input.asset_type),
          modelId: input.model_id,
          serialNumber: input.manufacturer_serial_number,
        },
        actor,
      );
      return serializeAsset(asset, null);
    });
  }

  @Patch(':asset_id')
  @RequirePermissions('asset:manage')
  @ApiOperation({ summary: 'Update Asset descriptive information' })
  @ApiParam({ name: 'asset_id', required: true, type: String })
  @ApiOkResponse({ description: 'Asset updated.' })
  @ApiBadRequestResponse({ description: 'The Asset request is invalid.' })
  @ApiNotFoundResponse({ description: 'Asset was not found.' })
  update(
    @Req() request: AssetHttpRequest,
    @Param() rawParams: AssetParamsDto,
    @Body() rawBody: UpdateAssetRequestDto,
  ) {
    return this.execute(async () => {
      const actor = requireAssetAdmin(request);
      const params = parseAssetRequest(
        assetParamsSchema,
        rawParams,
        'Invalid Asset ID',
      );
      const input = parseAssetRequest(
        updateAssetSchema,
        rawBody,
        'Invalid Asset update request',
      );
      const asset = await this.updateAsset.execute(
        params.asset_id,
        {
          name: input.name,
          ...(Object.hasOwn(input, 'model_id')
            ? { modelId: input.model_id }
            : {}),
          ...(Object.hasOwn(input, 'manufacturer_serial_number')
            ? { serialNumber: input.manufacturer_serial_number }
            : {}),
        },
        actor,
      );
      const reference = await this.getAsset.execute(params.asset_id as never);
      return serializeAsset(asset, reference?.currentPlacement ?? null);
    });
  }

  @Post(':asset_id/retire')
  @HttpCode(204)
  @RequirePermissions('asset:manage')
  @ApiOperation({
    summary:
      'Retire an unassigned Asset and revoke any active Fleet Agent binding',
  })
  @ApiParam({ name: 'asset_id', required: true, type: String })
  @ApiNoContentResponse({ description: 'Asset retired or already retired.' })
  @ApiNotFoundResponse({ description: 'Asset was not found.' })
  @ApiConflictResponse({
    description: 'Asset is in maintenance or assigned to a Rack.',
  })
  async retire(
    @Req() request: AssetHttpRequest,
    @Param() rawParams: AssetParamsDto,
  ): Promise<void> {
    return this.execute(async () => {
      const actor = requireAssetAdmin(request);
      const params = parseAssetRequest(
        assetParamsSchema,
        rawParams,
        'Invalid Asset ID',
      );
      await this.retireAsset.execute(params.asset_id, actor);
    });
  }

  @Post(':asset_id/unretire')
  @HttpCode(204)
  @RequirePermissions('asset:manage')
  @ApiOperation({ summary: 'Restore a retired Asset to ACTIVE' })
  @ApiParam({ name: 'asset_id', required: true, type: String })
  @ApiNoContentResponse({
    description: 'Asset restored.',
  })
  @ApiNotFoundResponse({ description: 'Asset was not found.' })
  @ApiConflictResponse({
    description:
      'Asset is not retired, placed, or has an active Agent binding.',
  })
  async unretire(
    @Req() request: AssetHttpRequest,
    @Param() rawParams: AssetParamsDto,
  ): Promise<void> {
    return this.execute(async () => {
      const actor = requireAssetAdmin(request);
      const params = parseAssetRequest(
        assetParamsSchema,
        rawParams,
        'Invalid Asset ID',
      );
      await this.unretireAsset.execute(params.asset_id, actor);
    });
  }

  @Delete(':asset_id/purge')
  @HttpCode(204)
  @RequirePermissions('asset:manage')
  @ApiOperation({
    summary:
      'Permanently delete an unplaced Asset and revoke any active Fleet Agent binding',
  })
  @ApiParam({ name: 'asset_id', required: true, type: String })
  @ApiNoContentResponse({ description: 'Asset permanently deleted.' })
  @ApiNotFoundResponse({ description: 'Asset was not found.' })
  @ApiConflictResponse({
    description: 'Asset has active dependencies or is in maintenance.',
  })
  async purge(
    @Req() request: AssetHttpRequest,
    @Param() rawParams: AssetParamsDto,
  ): Promise<void> {
    return this.execute(async () => {
      const actor = requireAssetAdmin(request);
      const params = parseAssetRequest(
        assetParamsSchema,
        rawParams,
        'Invalid Asset ID',
      );
      await this.purgeAsset.execute(params.asset_id, actor);
    });
  }

  @Post(':asset_id/maintenance-state')
  @HttpCode(200)
  @RequirePermissions('maintenance:manage')
  @ApiOperation({
    summary:
      'Manually transition an Asset between ACTIVE and MAINTENANCE (audited)',
  })
  @ApiParam({ name: 'asset_id', required: true, type: String })
  @ApiOkResponse({ description: 'Asset maintenance state updated.' })
  @ApiBadRequestResponse({ description: 'Invalid maintenance state request.' })
  @ApiNotFoundResponse({ description: 'Asset was not found.' })
  @ApiConflictResponse({ description: 'Asset cannot transition state.' })
  async updateMaintenanceState(
    @Req() request: AssetHttpRequest,
    @Param() rawParams: AssetParamsDto,
    @Body() rawBody: ChangeAssetMaintenanceStateDto,
  ) {
    return this.execute(async () => {
      if (!this.changeMaintenanceState) {
        throw new Error('ChangeAssetMaintenanceStateUseCase is not wired');
      }
      const userId = request.user?.userId;
      if (!userId) {
        throw new ForbiddenException('Authenticated actor is required');
      }
      const params = parseAssetRequest(
        assetParamsSchema,
        rawParams,
        'Invalid Asset ID',
      );
      const input = parseAssetRequest(
        changeAssetMaintenanceStateSchema,
        rawBody,
        'Invalid maintenance state request',
      );
      await this.changeMaintenanceState.requestMaintenanceStateChange(
        {
          assetId: params.asset_id as never,
          targetState: input.target_state,
          reason: input.reason,
          source: {
            type: 'manual',
            ...(input.ticket_id ? { ticketId: input.ticket_id } : {}),
          },
        },
        {
          type: 'user',
          id: userId,
          context: request.requestId
            ? { request_id: request.requestId }
            : undefined,
        },
      );
      const reference = await this.getAsset.execute(params.asset_id as never);
      if (!reference) {
        throw new AssetReferenceNotFoundError('Asset');
      }
      return {
        id: reference.id,
        name: reference.name,
        lifecycle_state: reference.lifecycleState,
        reason: input.reason,
        ticket_id: input.ticket_id ?? null,
      };
    });
  }

  private async execute<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof AssetReferenceNotFoundError)
        throw new NotFoundException(error.message);
      if (error instanceof AssetRetirementConflictError)
        throw new ConflictException(error.message);
      if (error instanceof AssetMaintenanceLockedConflictError)
        throw new ConflictException(error.message);
      if (error instanceof AssetPurgeConflictError)
        throw new ConflictException({
          code: error.code,
          message: error.message,
        });
      if (
        error instanceof DomainError &&
        error.code === 'ASSET_INVALID_RETIREMENT'
      ) {
        throw new ConflictException(error.message);
      }
      if (error instanceof DomainError)
        throw new BadRequestException({ message: error.message });
      if (error instanceof QrMappingConflictError)
        throw new ConflictException(error.message);
      if (error instanceof ForbiddenException) throw error;
      throw error;
    }
  }
}

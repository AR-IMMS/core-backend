import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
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
import { RequirePermissions } from '@modules/iam';
import {
  AssetParamsDto,
  RegisterAssetRequestDto,
  UpdateAssetRequestDto,
  assetParamsSchema,
  parseAssetRequest,
  registerAssetSchema,
  updateAssetSchema,
} from './asset-registry.schemas';
import {
  parseIdempotencyKey,
  requireAssetAdmin,
  type AssetHttpRequest,
} from './asset-http-support';
import { QrMappingConflictError } from '../../application/qr/qr-mapping.errors';
import { serializeAsset } from './asset-serializer';
import { assetTypeIdFromCode } from './asset-type-code';
import {
  FleetCascadeUnlinkDisabledError,
  NodeLifecycleCascadeAcceptedError,
  NodeLifecycleConflictError,
  NodeLifecycleIdempotencyConflictError,
  NodeLifecycleRejectedError,
} from '../../application/lifecycle/node-lifecycle.errors';
import { NodeLifecyclePendingError } from '../../application/lifecycle/node-lifecycle-orchestrator';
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
  ) {}

  @Post()
  @RequirePermissions('asset:manage')
  @ApiOperation({ summary: 'Register a physical Asset' })
  @ApiCreatedResponse({ description: 'Asset registered.' })
  @ApiBadRequestResponse({ description: 'The Asset request is invalid.' })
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
      'Retire an unassigned Asset, cascading active Fleet Agent unlink if linked',
  })
  @ApiNoContentResponse({ description: 'Asset retired or already retired.' })
  @ApiNotFoundResponse({ description: 'Asset was not found.' })
  @ApiConflictResponse({
    description:
      'Asset is in maintenance, assigned to a Rack, or has a legacy active Agent binding.',
  })
  async retire(
    @Req() request: AssetHttpRequest,
    @Param() rawParams: AssetParamsDto,
    @Headers('idempotency-key') idempotencyHeader?: string,
    @Res({ passthrough: true }) response?: Response,
  ): Promise<void | {
    operation_id: string;
    stage: string;
    retry_url: string;
  }> {
    return this.execute(async () => {
      const actor = requireAssetAdmin(request);
      const params = parseAssetRequest(
        assetParamsSchema,
        rawParams,
        'Invalid Asset ID',
      );
      try {
        await this.retireAsset.execute(params.asset_id, actor, {
          idempotencyKey: parseIdempotencyKey(idempotencyHeader),
        });
      } catch (error) {
        if (error instanceof NodeLifecycleCascadeAcceptedError) {
          response?.status(202);
          return {
            operation_id: error.operationId,
            stage: error.stage,
            retry_url: `/api/v1/asset-topology/node-lifecycle-operations/${error.operationId}/retry`,
          };
        }
        throw error;
      }
    });
  }

  @Post(':asset_id/unretire')
  @HttpCode(204)
  @RequirePermissions('asset:manage')
  @ApiOperation({ summary: 'Restore a retired Asset to ACTIVE' })
  @ApiNoContentResponse({
    description: 'Asset restored; its Agent enrollment gate remains closed.',
  })
  @ApiNotFoundResponse({ description: 'Asset was not found.' })
  @ApiConflictResponse({
    description:
      'Asset is not retired, placed, or has an active Agent binding.',
  })
  async unretire(
    @Req() request: AssetHttpRequest,
    @Param() rawParams: AssetParamsDto,
    @Headers('idempotency-key') idempotencyHeader?: string,
  ): Promise<void> {
    return this.execute(async () => {
      const actor = requireAssetAdmin(request);
      const params = parseAssetRequest(
        assetParamsSchema,
        rawParams,
        'Invalid Asset ID',
      );
      await this.unretireAsset.execute(params.asset_id, actor, {
        idempotencyKey: parseIdempotencyKey(idempotencyHeader),
      });
    });
  }

  @Delete(':asset_id/purge')
  @HttpCode(204)
  @RequirePermissions('asset:manage')
  @ApiOperation({
    summary:
      'Permanently delete an unplaced Asset, cascading active Fleet Agent unlink if linked',
  })
  @ApiNoContentResponse({ description: 'Asset permanently deleted.' })
  @ApiNotFoundResponse({ description: 'Asset was not found.' })
  @ApiConflictResponse({
    description: 'Asset has active dependencies or is in maintenance.',
  })
  async purge(
    @Req() request: AssetHttpRequest,
    @Param() rawParams: AssetParamsDto,
    @Headers('idempotency-key') idempotencyHeader?: string,
    @Res({ passthrough: true }) response?: Response,
  ): Promise<void | {
    operation_id: string;
    stage: string;
    retry_url: string;
  }> {
    return this.execute(async () => {
      const actor = requireAssetAdmin(request);
      const params = parseAssetRequest(
        assetParamsSchema,
        rawParams,
        'Invalid Asset ID',
      );
      try {
        await this.purgeAsset.execute(params.asset_id, actor, {
          idempotencyKey: parseIdempotencyKey(idempotencyHeader),
        });
      } catch (error) {
        if (error instanceof NodeLifecycleCascadeAcceptedError) {
          response?.status(202);
          return {
            operation_id: error.operationId,
            stage: error.stage,
            retry_url: `/api/v1/asset-topology/node-lifecycle-operations/${error.operationId}/retry`,
          };
        }
        throw error;
      }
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
      if (error instanceof AssetPurgeConflictError)
        throw new ConflictException({
          code: error.code,
          message: error.message,
        });
      if (
        error instanceof NodeLifecycleConflictError ||
        error instanceof NodeLifecycleIdempotencyConflictError ||
        error instanceof NodeLifecycleRejectedError
      ) {
        throw new ConflictException({
          code: error.code,
          ...(error instanceof NodeLifecycleConflictError
            ? { operation_id: error.operationId }
            : {}),
        });
      }
      if (error instanceof FleetCascadeUnlinkDisabledError) {
        throw new ServiceUnavailableException({
          code: error.code,
          message: error.message,
        });
      }
      if (error instanceof NodeLifecyclePendingError) {
        throw new ServiceUnavailableException({
          code: 'NODE_LIFECYCLE_PENDING',
          operation_id: error.operationId,
          stage: error.stage,
        });
      }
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

import {
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { RequirePermissions } from '@modules/iam';
import type { RoleCode } from '@modules/iam';
import type { AssetReference, RackReference } from '../../contracts';
import {
  QrMappingNotFoundError,
  QrMappingTargetNotFoundError,
  QrMappingUseCases,
} from '../../application/qr/qr-mapping.use-cases';
import { QrMappingConflictError } from '../../application/qr/qr-mapping.errors';
import type { QrTargetType } from '../../application/qr/qr-mapping-store.port';
import { assetTypeCodeFromId } from '../assets/asset-type-code';

interface Request {
  readonly user: { readonly userId: string; readonly role: RoleCode };
  readonly requestId?: string;
}

const assetQrParamsSchema = z.strictObject({
  asset_id: z.string().trim().min(1).max(128),
});
const rackQrParamsSchema = z.strictObject({
  rack_id: z.string().trim().min(1).max(128),
});
const qrValueParamsSchema = z.strictObject({
  value: z.string().trim().min(1).max(128),
});

class AssetQrParamsDto extends createZodDto(assetQrParamsSchema) {}
class RackQrParamsDto extends createZodDto(rackQrParamsSchema) {}
class QrValueParamsDto extends createZodDto(qrValueParamsSchema) {}

@ApiTags('Asset Topology - QR')
@ApiBearerAuth('HumanAccessToken')
@Controller('asset-topology')
export class QrMappingController {
  constructor(private readonly mappings: QrMappingUseCases) {}

  @Get('assets/:asset_id/qr')
  @RequirePermissions('asset:read')
  @ApiOperation({ summary: 'Read the active Asset QR mapping' })
  @ApiParam({ name: 'asset_id', required: true, type: String })
  @ApiOkResponse({ description: 'Current active QR mapping for the Asset.' })
  @ApiNotFoundResponse({ description: 'Asset has no active QR mapping.' })
  getAssetMapping(@Param() params: AssetQrParamsDto) {
    return this.readActiveMapping('asset', params.asset_id);
  }

  @Post('assets/:asset_id/qr')
  @HttpCode(200)
  @RequirePermissions('asset:manage')
  @ApiOperation({ summary: 'Generate or replace an Asset QR mapping' })
  @ApiParam({ name: 'asset_id', required: true, type: String })
  @ApiOkResponse({ description: 'New opaque QR mapping generated.' })
  @ApiNotFoundResponse({ description: 'Asset was not found.' })
  @ApiConflictResponse({ description: 'Asset QR assignment conflict.' })
  assignAsset(@Req() request: Request, @Param() params: AssetQrParamsDto) {
    return this.mutate(request, 'asset', params.asset_id, false);
  }

  @Delete('assets/:asset_id/qr')
  @RequirePermissions('asset:manage')
  @ApiOperation({ summary: 'Deactivate the active Asset QR mapping' })
  @ApiParam({ name: 'asset_id', required: true, type: String })
  @ApiOkResponse({ description: 'Active Asset QR mapping deactivated.' })
  @ApiNotFoundResponse({
    description: 'Asset or active QR mapping was not found.',
  })
  @ApiConflictResponse({ description: 'Asset QR deactivation conflict.' })
  deactivateAsset(@Req() request: Request, @Param() params: AssetQrParamsDto) {
    return this.mutate(request, 'asset', params.asset_id, true);
  }

  @Get('racks/:rack_id/qr')
  @RequirePermissions('asset:read')
  @ApiOperation({ summary: 'Read the active Rack QR mapping' })
  @ApiParam({ name: 'rack_id', required: true, type: String })
  @ApiOkResponse({ description: 'Current active QR mapping for the Rack.' })
  @ApiNotFoundResponse({ description: 'Rack has no active QR mapping.' })
  getRackMapping(@Param() params: RackQrParamsDto) {
    return this.readActiveMapping('rack', params.rack_id);
  }

  @Post('racks/:rack_id/qr')
  @HttpCode(200)
  @RequirePermissions('asset:manage')
  @ApiOperation({ summary: 'Generate or replace a Rack QR mapping' })
  @ApiParam({ name: 'rack_id', required: true, type: String })
  @ApiOkResponse({ description: 'New opaque QR mapping generated.' })
  @ApiNotFoundResponse({ description: 'Rack was not found.' })
  @ApiConflictResponse({ description: 'Rack QR assignment conflict.' })
  assignRack(@Req() request: Request, @Param() params: RackQrParamsDto) {
    return this.mutate(request, 'rack', params.rack_id, false);
  }

  @Delete('racks/:rack_id/qr')
  @RequirePermissions('asset:manage')
  @ApiOperation({ summary: 'Deactivate the active Rack QR mapping' })
  @ApiParam({ name: 'rack_id', required: true, type: String })
  @ApiOkResponse({ description: 'Active Rack QR mapping deactivated.' })
  @ApiNotFoundResponse({
    description: 'Rack or active QR mapping was not found.',
  })
  @ApiConflictResponse({ description: 'Rack QR deactivation conflict.' })
  deactivateRack(@Req() request: Request, @Param() params: RackQrParamsDto) {
    return this.mutate(request, 'rack', params.rack_id, true);
  }

  @Get('qr/:value')
  @RequirePermissions('asset:read')
  @ApiOperation({
    summary: 'Resolve an active QR mapping to current target data',
  })
  @ApiParam({ name: 'value', required: true, type: String })
  @ApiOkResponse({ description: 'Current target data for the active mapping.' })
  @ApiNotFoundResponse({ description: 'No active mapping or target exists.' })
  async resolve(@Param() params: QrValueParamsDto) {
    const result = await this.mappings.resolve(params.value);
    if (!result) throw new NotFoundException('Active QR mapping was not found');
    return {
      ...result,
      target: serializeQrTarget(result.target_type, result.target),
    };
  }

  private async readActiveMapping(type: QrTargetType, id: string) {
    const mapping = await this.mappings.getActiveMapping(type, id);
    if (
      !mapping ||
      !mapping.active ||
      mapping.targetType !== type ||
      mapping.targetId !== id
    ) {
      throw new NotFoundException('Active QR mapping was not found');
    }
    return {
      target_type: mapping.targetType,
      target_id: mapping.targetId,
      qr_value: mapping.value,
      active: true,
    };
  }

  private async mutate(
    request: Request,
    type: QrTargetType,
    id: string,
    deactivate: boolean,
  ) {
    if (request.user.role !== 'IT_ADMIN')
      throw new ForbiddenException('Only IT Admins can manage QR mappings.');
    const actor = {
      type: 'user',
      id: request.user.userId,
      context: request.requestId
        ? { request_id: request.requestId }
        : undefined,
    };
    try {
      if (deactivate) {
        await this.mappings.deactivate(type, id, actor);
        return { target_type: type, target_id: id, active: false };
      }
      const mapping = await this.mappings.assign(type, id, actor);
      return {
        target_type: type,
        target_id: id,
        qr_value: mapping.value,
        active: true,
      };
    } catch (error) {
      if (
        error instanceof QrMappingTargetNotFoundError ||
        error instanceof QrMappingNotFoundError
      )
        throw new NotFoundException(error.message);
      if (error instanceof QrMappingConflictError)
        throw new ConflictException(error.message);
      throw error;
    }
  }
}

function serializeQrTarget(
  type: QrTargetType,
  target: AssetReference | RackReference,
) {
  if (type === 'asset') {
    const asset = target as AssetReference;
    return {
      id: asset.id,
      name: asset.name,
      asset_type: assetTypeCodeFromId(asset.assetTypeId),
      lifecycle_state: asset.lifecycleState,
      current_placement: asset.currentPlacement
        ? {
            rack_id: asset.currentPlacement.rackId,
            u_position: asset.currentPlacement.uPosition,
          }
        : null,
    };
  }

  const rack = target as RackReference;
  return {
    id: rack.id,
    name: rack.name,
    u_capacity: rack.uCapacity,
    status: rack.status,
    location_label: rack.currentLocation
      ? formatLocationLabel(
          rack.currentLocation.row,
          rack.currentLocation.column,
        )
      : null,
    current_location: rack.currentLocation
      ? {
          room_id: rack.currentLocation.roomId,
          column: rack.currentLocation.column,
          row: rack.currentLocation.row,
          rotation: rack.currentLocation.rotation,
        }
      : null,
  };
}

function formatLocationLabel(row: number, column: number): string {
  let value = row + 1;
  let label = '';
  while (value > 0) {
    value -= 1;
    label = String.fromCharCode(65 + (value % 26)) + label;
    value = Math.floor(value / 26);
  }
  return `${label}-${column + 1}`;
}

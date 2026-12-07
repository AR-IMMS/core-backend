import { NotFoundException, RequestMethod } from '@nestjs/common';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { HTTP_ROUTE_POLICY_METADATA } from '@platform/http/api';
import { QrMappingUseCases } from '../../../application/qr/qr-mapping.use-cases';
import { QrMappingController } from '../qr-mapping.controller';

describe('QrMappingController', () => {
  it('declares the target QR reads as GET routes requiring asset:read', () => {
    const assetHandler = Object.getOwnPropertyDescriptor(
      QrMappingController.prototype,
      'getAssetMapping',
    )?.value as object;
    const rackHandler = Object.getOwnPropertyDescriptor(
      QrMappingController.prototype,
      'getRackMapping',
    )?.value as object;

    expect(Reflect.getMetadata(PATH_METADATA, assetHandler)).toBe(
      'assets/:asset_id/qr',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, assetHandler)).toBe(
      RequestMethod.GET,
    );
    expect(
      Reflect.getMetadata(HTTP_ROUTE_POLICY_METADATA, assetHandler),
    ).toEqual({ kind: 'permissions', permissions: ['asset:read'] });
    expect(Reflect.getMetadata(PATH_METADATA, rackHandler)).toBe(
      'racks/:rack_id/qr',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, rackHandler)).toBe(
      RequestMethod.GET,
    );
    expect(
      Reflect.getMetadata(HTTP_ROUTE_POLICY_METADATA, rackHandler),
    ).toEqual({ kind: 'permissions', permissions: ['asset:read'] });
  });

  it('serializes the current Asset target with the public REST field names', async () => {
    const mappings = {
      resolve: jest.fn().mockResolvedValue({
        target_type: 'asset',
        target_id: 'asset-1',
        target: {
          id: 'asset-1',
          name: 'Node 1',
          assetTypeId: 'type-node',
          lifecycleState: 'ACTIVE',
          currentPlacement: { rackId: 'rack-1', uPosition: 2 },
        },
      }),
    };
    const controller = new QrMappingController(
      mappings as unknown as QrMappingUseCases,
    );

    await expect(controller.resolve({ value: 'opaque' })).resolves.toEqual({
      target_type: 'asset',
      target_id: 'asset-1',
      target: {
        id: 'asset-1',
        name: 'Node 1',
        asset_type: 'NODE',
        lifecycle_state: 'ACTIVE',
        current_placement: { rack_id: 'rack-1', u_position: 2 },
      },
    });
  });

  it('serializes the current Rack target with the public REST field names', async () => {
    const mappings = {
      resolve: jest.fn().mockResolvedValue({
        target_type: 'rack',
        target_id: 'rack-1',
        target: {
          id: 'rack-1',
          name: 'Rack 1',
          uCapacity: 42,
          currentLocation: {
            roomId: 'room-1',
            column: 1,
            row: 2,
            rotation: 90,
          },
        },
      }),
    };
    const controller = new QrMappingController(
      mappings as unknown as QrMappingUseCases,
    );

    await expect(controller.resolve({ value: 'opaque' })).resolves.toEqual({
      target_type: 'rack',
      target_id: 'rack-1',
      target: {
        id: 'rack-1',
        name: 'Rack 1',
        u_capacity: 42,
        location_label: 'C-2',
        current_location: {
          room_id: 'room-1',
          column: 1,
          row: 2,
          rotation: 90,
        },
      },
    });
  });

  it('returns the active Asset QR mapping by target ID', async () => {
    const mappings = {
      getActiveMapping: jest.fn().mockResolvedValue({
        targetType: 'asset',
        targetId: 'asset-1',
        value: 'opaque-asset-qr',
        active: true,
      }),
    };
    const controller = new QrMappingController(
      mappings as unknown as QrMappingUseCases,
    );

    await expect(
      controller.getAssetMapping({ asset_id: 'asset-1' }),
    ).resolves.toEqual({
      target_type: 'asset',
      target_id: 'asset-1',
      qr_value: 'opaque-asset-qr',
      active: true,
    });
    expect(mappings.getActiveMapping).toHaveBeenCalledWith('asset', 'asset-1');
  });

  it('returns the active Rack QR mapping by target ID', async () => {
    const mappings = {
      getActiveMapping: jest.fn().mockResolvedValue({
        targetType: 'rack',
        targetId: 'rack-1',
        value: 'opaque-rack-qr',
        active: true,
      }),
    };
    const controller = new QrMappingController(
      mappings as unknown as QrMappingUseCases,
    );

    await expect(
      controller.getRackMapping({ rack_id: 'rack-1' }),
    ).resolves.toEqual({
      target_type: 'rack',
      target_id: 'rack-1',
      qr_value: 'opaque-rack-qr',
      active: true,
    });
    expect(mappings.getActiveMapping).toHaveBeenCalledWith('rack', 'rack-1');
  });

  it('returns 404 when a target has no active QR mapping', async () => {
    const mappings = { getActiveMapping: jest.fn().mockResolvedValue(null) };
    const controller = new QrMappingController(mappings as never);

    await expect(
      controller.getAssetMapping({ asset_id: 'asset-1' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

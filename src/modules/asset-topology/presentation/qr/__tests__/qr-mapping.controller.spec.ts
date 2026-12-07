import { QrMappingUseCases } from '../../../application/qr/qr-mapping.use-cases';
import { QrMappingController } from '../qr-mapping.controller';

describe('QrMappingController', () => {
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
});

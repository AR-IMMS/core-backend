/* eslint-disable @typescript-eslint/require-await -- Controller dependencies are Promise-returning test doubles. */
import { RackController } from '../rack.controller';
import { DomainError } from '../../../domain/shared/domain-error';
import { HTTP_ROUTE_POLICY_METADATA } from '@platform/http/api';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';

describe('RackController', () => {
  it('exposes Rack purge as a distinct protected DELETE route', () => {
    const handler = Object.getOwnPropertyDescriptor(
      RackController.prototype,
      'purge',
    )?.value as object | undefined;
    expect(handler).toBeDefined();
    if (!handler) return;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(
      'racks/:rack_id/purge',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(3);
    expect(Reflect.getMetadata(HTTP_ROUTE_POLICY_METADATA, handler)).toEqual({
      kind: 'permissions',
      permissions: ['asset:manage'],
    });
    expect(Reflect.getMetadata('__httpCode__', handler)).toBe(204);
  });

  it('lists Racks with optional name and status filters', async () => {
    const queries = {
      listRacks: jest.fn(async () => [
        {
          id: 'rack-1',
          name: 'Core Rack',
          uCapacity: 42,
          status: 'ACTIVE',
          currentLocation: null,
        },
      ]),
    };
    const controller = new RackController({} as never, queries as never);

    await expect(
      controller.listRacks({ search: 'core', status: 'RETIRED' }),
    ).resolves.toEqual([
      {
        id: 'rack-1',
        name: 'Core Rack',
        u_capacity: 42,
        status: 'ACTIVE',
        location_label: null,
        current_location: null,
      },
    ]);
    expect(queries.listRacks).toHaveBeenCalledWith('core', 'RETIRED');
  });

  it('prevents caching a Room map that includes mutable Room and Rack data', async () => {
    const queries = {
      getRoomMap: jest.fn(async () => ({
        id: 'room-1',
        status: 'ACTIVE',
        widthMm: 1000,
        depthMm: 1000,
        gridSnapMm: 100,
        columns: 10,
        rows: 10,
        layoutRevision: 2,
        walkwayCells: [],
        capacity: {
          totalCells: 100,
          rackCapacityCells: 100,
          activeRackCount: 0,
          freeRackCells: 100,
        },
        racks: [],
      })),
    };
    const controller = new RackController({} as never, queries as never);
    const response = { setHeader: jest.fn() };

    await controller.getRoomMap({ room_id: 'room-1' }, response);

    expect(response.setHeader).toHaveBeenCalledWith('ETag', '"2"');
    expect(response.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'no-store',
    );
  });

  it('removes a Rack from its Room and returns the updated layout ETag', async () => {
    const management = {
      unplace: jest.fn(async () => ({
        value: {},
        layoutRevisions: [{ roomId: 'room-1', revision: 4 }],
      })),
    };
    const queries = {
      getRack: jest.fn(async () => ({
        id: 'rack-1',
        name: 'Core Rack',
        uCapacity: 42,
        currentLocation: null,
      })),
    };
    const controller = new RackController(
      management as never,
      queries as never,
    );
    const response = { setHeader: jest.fn() };

    await expect(
      controller.unplace(
        {
          user: { userId: 'admin-1', role: 'IT_ADMIN' },
          headers: { 'if-match': '"3"' },
        },
        { rack_id: 'rack-1' },
        response,
      ),
    ).resolves.toMatchObject({
      id: 'rack-1',
      name: 'Core Rack',
      location_label: null,
      current_location: null,
      layout_revisions: [{ room_id: 'room-1', revision: 4 }],
    });
    expect(management.unplace).toHaveBeenCalledWith(
      'rack-1',
      { expectedLayoutRevision: 3 },
      { type: 'user', id: 'admin-1' },
    );
    expect(response.setHeader).toHaveBeenCalledWith('ETag', '"4"');
  });

  it('returns an already-unplaced Rack without requiring If-Match', async () => {
    const management = {
      unplace: jest.fn(async () => ({ value: {}, layoutRevisions: [] })),
    };
    const queries = {
      getRack: jest.fn(async () => ({
        id: 'rack-1',
        name: 'Core Rack',
        uCapacity: 42,
        currentLocation: null,
      })),
    };
    const controller = new RackController(
      management as never,
      queries as never,
    );
    const response = { setHeader: jest.fn() };

    await expect(
      controller.unplace(
        { user: { userId: 'admin-1', role: 'IT_ADMIN' } },
        { rack_id: 'rack-1' },
        response,
      ),
    ).resolves.toMatchObject({
      id: 'rack-1',
      current_location: null,
      layout_revisions: [],
    });
    expect(management.unplace).toHaveBeenCalledWith(
      'rack-1',
      {},
      {
        type: 'user',
        id: 'admin-1',
      },
    );
    expect(response.setHeader).not.toHaveBeenCalled();
  });

  it('returns 428 when a placed Rack is unplaced without If-Match', async () => {
    const controller = new RackController(
      {
        unplace: jest.fn(async () => {
          throw new DomainError(
            'ROOM_LAYOUT_REVISION_REQUIRED',
            'Expected Room layout revision is required to unplace a Rack',
          );
        }),
      } as never,
      {} as never,
    );

    await expect(
      controller.unplace(
        { user: { userId: 'admin-1', role: 'IT_ADMIN' } },
        { rack_id: 'rack-1' },
      ),
    ).rejects.toHaveProperty('status', 428);
  });

  it('returns a Room map with no Racks when there are no Rack placements', async () => {
    const queries = {
      getRoomMap: jest.fn(async () => ({
        id: 'room-empty',
        status: 'ACTIVE',
        widthMm: 2_000,
        depthMm: 1_000,
        gridSnapMm: 1_000,
        columns: 2,
        rows: 1,
        layoutRevision: 0,
        walkwayCells: [],
        capacity: {
          totalCells: 2,
          rackCapacityCells: 2,
          activeRackCount: 0,
          freeRackCells: 2,
        },
        racks: [],
      })),
    };
    const controller = new RackController({} as never, queries as never);

    await expect(
      controller.getRoomMap({ room_id: 'room-empty' }),
    ).resolves.toMatchObject({
      id: 'room-empty',
      capacity: {
        active_rack_count: 0,
        free_rack_cells: 2,
      },
      racks: [],
    });
  });

  it('returns Room-map cells with the HTTP snake-case contract', async () => {
    const management = {};
    const queries = {
      getRoomMap: jest.fn(async () => ({
        id: 'room-1',
        status: 'ACTIVE',
        widthMm: 5_250,
        depthMm: 4_100,
        gridSnapMm: 500,
        columns: 10,
        rows: 8,
        layoutRevision: 3,
        walkwayCells: [{ column: 0, row: 0 }],
        capacity: {
          totalCells: 80,
          rackCapacityCells: 79,
          activeRackCount: 1,
          freeRackCells: 78,
        },
        racks: [
          {
            id: 'rack-1',
            name: 'Core Rack',
            uCapacity: 42,
            currentLocation: {
              roomId: 'room-1',
              column: 2,
              row: 3,
              rotation: 90,
            },
          },
        ],
      })),
    };
    const controller = new RackController(
      management as never,
      queries as never,
    );
    const response = { setHeader: jest.fn() };

    await expect(
      controller.getRoomMap({ room_id: 'room-1' }, response),
    ).resolves.toEqual({
      id: 'room-1',
      status: 'ACTIVE',
      width_mm: 5_250,
      depth_mm: 4_100,
      grid_snap_mm: 500,
      grid: { columns: 10, rows: 8, origin: 'lower-left' },
      layout_revision: 3,
      walkway_cells: [{ column: 0, row: 0 }],
      capacity: {
        total_cells: 80,
        rack_capacity_cells: 79,
        active_rack_count: 1,
        free_rack_cells: 78,
      },
      racks: [
        {
          rack_id: 'rack-1',
          name: 'Core Rack',
          column: 2,
          row: 3,
          rotation: 90,
          u_capacity: 42,
          location_label: 'D-3',
        },
      ],
    });
    expect(response.setHeader).toHaveBeenCalledWith('ETag', '"3"');
  });

  it('requires an IT Admin role for Rack creation', async () => {
    const controller = new RackController({} as never, {} as never);
    await expect(
      controller.create(
        { user: { userId: 'tech-1', role: 'TECHNICIAN' } },
        { room_id: 'room-1' },
        {
          name: 'Core Rack',
          column: 0,
          row: 0,
          rotation: 0,
          u_capacity: 42,
        },
      ),
    ).rejects.toThrow('Only IT Admins can manage Racks.');
  });

  it('passes a partial name update and returns the updated Rack', async () => {
    const management = { update: jest.fn(async () => undefined) };
    const queries = {
      getRack: jest.fn(async () => ({
        id: 'rack-1',
        name: 'Edge Rack',
        uCapacity: 42,
        currentLocation: null,
      })),
    };
    const controller = new RackController(
      management as never,
      queries as never,
    );

    await expect(
      controller.update(
        { user: { userId: 'admin-1', role: 'IT_ADMIN' } },
        { rack_id: 'rack-1' },
        { name: 'Edge Rack' },
      ),
    ).resolves.toMatchObject({ id: 'rack-1', name: 'Edge Rack' });
    expect(management.update).toHaveBeenCalledWith(
      'rack-1',
      { name: 'Edge Rack', uCapacity: undefined },
      { type: 'user', id: 'admin-1' },
    );
  });

  it('accepts a required name and includes it in the Rack creation response', async () => {
    const management = {
      create: jest.fn(async () => ({
        value: { id: 'rack-1' },
        layoutRevisions: [{ roomId: 'room-1', revision: 1 }],
      })),
    };
    const queries = {
      getRack: jest.fn(async () => ({
        id: 'rack-1',
        name: 'Core Rack',
        uCapacity: 42,
        currentLocation: {
          roomId: 'room-1',
          column: 3,
          row: 3,
          rotation: 0,
        },
      })),
    };
    const controller = new RackController(
      management as never,
      queries as never,
    );
    const response = { setHeader: jest.fn() };

    await expect(
      controller.create(
        {
          user: { userId: 'admin-1', role: 'IT_ADMIN' },
          headers: { 'if-match': '"0"' },
        },
        { room_id: 'room-1' },
        {
          name: 'Core Rack',
          column: 3,
          row: 3,
          rotation: 0,
          u_capacity: 42,
        },
        response,
      ),
    ).resolves.toEqual({
      id: 'rack-1',
      name: 'Core Rack',
      u_capacity: 42,
      location_label: 'D-4',
      current_location: {
        room_id: 'room-1',
        column: 3,
        row: 3,
        rotation: 0,
      },
      layout_revisions: [{ room_id: 'room-1', revision: 1 }],
    });
    expect(management.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Core Rack' }),
      { type: 'user', id: 'admin-1' },
    );
    expect(response.setHeader).toHaveBeenCalledWith('ETag', '"1"');
  });

  it('formats Room-map row labels beyond Z', async () => {
    const controller = new RackController(
      {} as never,
      {
        getRoomMap: jest.fn(async () => ({
          id: 'room-1',
          widthMm: 1_000,
          depthMm: 27_000,
          gridSnapMm: 1_000,
          columns: 1,
          rows: 27,
          layoutRevision: 1,
          walkwayCells: [],
          capacity: {
            totalCells: 27,
            rackCapacityCells: 27,
            activeRackCount: 1,
            freeRackCells: 26,
          },
          racks: [
            {
              id: 'rack-1',
              name: 'Core Rack',
              uCapacity: 42,
              currentLocation: {
                roomId: 'room-1',
                column: 0,
                row: 26,
                rotation: 0,
              },
            },
          ],
        })),
      } as never,
    );

    await expect(
      controller.getRoomMap({ room_id: 'room-1' }),
    ).resolves.toMatchObject({
      racks: [{ name: 'Core Rack', location_label: 'AA-1' }],
    });
  });

  it('includes a coordinate-derived location label in Rack reads', async () => {
    const controller = new RackController(
      {} as never,
      {
        getRack: jest.fn(async () => ({
          id: 'rack-1',
          name: 'Core Rack',
          uCapacity: 42,
          currentLocation: {
            roomId: 'room-1',
            column: 3,
            row: 3,
            rotation: 0,
          },
        })),
      } as never,
    );

    await expect(controller.get({ rack_id: 'rack-1' })).resolves.toEqual({
      id: 'rack-1',
      name: 'Core Rack',
      u_capacity: 42,
      location_label: 'D-4',
      current_location: {
        room_id: 'room-1',
        column: 3,
        row: 3,
        rotation: 0,
      },
    });
  });

  it('returns a null location label for an unplaced Rack', async () => {
    const controller = new RackController(
      {} as never,
      {
        getRack: jest.fn(async () => ({
          id: 'rack-1',
          name: 'Core Rack',
          uCapacity: 42,
          status: 'RETIRED',
          currentLocation: null,
        })),
      } as never,
    );

    await expect(controller.get({ rack_id: 'rack-1' })).resolves.toMatchObject({
      name: 'Core Rack',
      status: 'RETIRED',
      location_label: null,
      current_location: null,
    });
  });

  it('requires asset:manage and IT Admin for Rack retirement', async () => {
    const management = {
      retire: jest.fn().mockResolvedValue(undefined),
      unretire: jest.fn().mockResolvedValue(undefined),
    };
    const controller = new RackController(management as never, {} as never);
    const request = { user: { userId: 'admin-1', role: 'IT_ADMIN' } } as never;
    const retireHandler = Object.getOwnPropertyDescriptor(
      RackController.prototype,
      'retire',
    )?.value as object;
    expect(
      Reflect.getMetadata(HTTP_ROUTE_POLICY_METADATA, retireHandler),
    ).toEqual({ kind: 'permissions', permissions: ['asset:manage'] });

    await expect(
      controller.retire(
        { user: { userId: 'operator', role: 'OPERATOR' } },
        { rack_id: 'rack-1' },
      ),
    ).rejects.toThrow();
    await expect(
      controller.retire(request, { rack_id: 'rack-1' }),
    ).resolves.toBeUndefined();
    await expect(
      controller.unretire(request, { rack_id: 'rack-1' }),
    ).resolves.toBeUndefined();
    expect(management.retire).toHaveBeenCalledWith('rack-1', {
      type: 'user',
      id: 'admin-1',
    });
    expect(management.unretire).toHaveBeenCalledWith('rack-1', {
      type: 'user',
      id: 'admin-1',
    });
  });

  it('returns queryable location history with effective intervals', async () => {
    const controller = new RackController(
      {} as never,
      {
        getRackLocationHistory: jest.fn(() =>
          Promise.resolve([
            {
              roomId: 'room-1',
              column: 2,
              row: 3,
              rotation: 90,
              validFrom: '2026-01-01T00:00:00.000Z',
              validTo: null,
            },
          ]),
        ),
      } as never,
    );

    await expect(
      controller.getLocationHistory({ rack_id: 'rack-1' }),
    ).resolves.toEqual({
      rack_id: 'rack-1',
      locations: [
        {
          room_id: 'room-1',
          column: 2,
          row: 3,
          rotation: 90,
          valid_from: '2026-01-01T00:00:00.000Z',
          valid_to: null,
        },
      ],
    });
  });
});

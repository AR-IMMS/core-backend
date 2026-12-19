import { BadRequestException } from '@nestjs/common';
import { AssetReadController } from '../asset-read.controller';
import { AssetModelReadController } from '../asset-model-read.controller';
import { assetModelListQuerySchema } from '../asset-registry.schemas';

describe('AssetReadController', () => {
  it('serves the Asset query and rejects malformed cursors', async () => {
    const get = {
      execute: jest.fn().mockResolvedValue({
        id: 'asset-1',
        name: 'Node',
        assetTypeId: 'type-node',
        lifecycleState: 'ACTIVE',
        currentPlacement: null,
      }),
    };
    const list = {
      execute: jest.fn().mockResolvedValue({
        assets: [],
        currentPlacements: new Map(),
        nextCursorAssetId: 'asset-2',
      }),
    };
    const controller = new AssetReadController(get as never, list as never);

    await expect(
      controller.get({ asset_id: 'asset-1' }),
    ).resolves.toMatchObject({
      id: 'asset-1',
      asset_type: 'NODE',
      current_placement: null,
      hardware: null,
    });
    get.execute.mockResolvedValueOnce({
      id: 'asset-2',
      name: 'Node 2',
      assetTypeId: 'type-node',
      lifecycleState: 'ACTIVE',
      agentId: '53f483f1-41e8-478f-97b5-2a408dddeaa7',
      currentPlacement: null,
      hardware: {
        serialNumber: 'PF3A9K21',
        cpuArch: 'amd64',
        primaryIp: '192.168.1.45',
        ipAddresses: ['192.168.1.45'],
        os: 'windows',
        osVersion: 'Windows 11 Pro 23H2',
        vendor: 'LENOVO',
        hostname: 'DESKTOP-WIN11',
        observedAt: '2026-12-19T09:12:34.000Z',
      },
    });
    await expect(
      controller.get({ asset_id: 'asset-2' }),
    ).resolves.toMatchObject({
      id: 'asset-2',
      hardware: {
        serial_number: 'PF3A9K21',
        cpu_arch: 'amd64',
        primary_ip: '192.168.1.45',
        ip_addresses: ['192.168.1.45'],
        os: 'windows',
        os_version: 'Windows 11 Pro 23H2',
        vendor: 'LENOVO',
        hostname: 'DESKTOP-WIN11',
        observed_at: '2026-12-19T09:12:34.000Z',
      },
    });
    await expect(
      controller.list({ cursor: 'not-json' } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts only cursor and page_size list query parameters', async () => {
    const controller = new AssetReadController(
      { execute: jest.fn() } as never,
      { execute: jest.fn() } as never,
    );
    await expect(
      controller.list({ filter: 'node' } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns Asset placement history using the REST field names', async () => {
    const controller = new AssetReadController(
      {
        getAssetPlacementHistory: jest.fn().mockResolvedValue([
          {
            rackId: 'rack-1',
            uPosition: 8,
            validFrom: '2026-10-20T00:00:00.000Z',
            validTo: null,
          },
        ]),
      } as never,
      { execute: jest.fn() } as never,
    );

    await expect(
      controller.placementHistory({ asset_id: 'asset-1' }),
    ).resolves.toEqual([
      {
        rack_id: 'rack-1',
        u_position: 8,
        valid_from: '2026-10-20T00:00:00.000Z',
        valid_to: null,
      },
    ]);
  });

  it('lists catalog Models for a supported Asset Type', async () => {
    const models = {
      execute: jest
        .fn()
        .mockResolvedValue([
          { id: 'model-1', assetTypeId: 'type-node', name: 'PowerEdge R750' },
        ]),
    };
    const controller = new AssetModelReadController(models as never);

    await expect(controller.list({ asset_type: 'NODE' })).resolves.toEqual([
      {
        id: 'model-1',
        asset_type: 'NODE',
        name: 'PowerEdge R750',
      },
    ]);
    expect(models.execute).toHaveBeenCalledWith('type-node');
  });

  it('rejects unsupported Asset Model list query parameters', () => {
    expect(
      assetModelListQuerySchema.safeParse({ search: 'server' }).success,
    ).toBe(false);
  });
});

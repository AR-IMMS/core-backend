import { ForbiddenException } from '@nestjs/common';
import { AssetWriteController } from '../asset-write.controller';
import { updateAssetSchema } from '../asset-registry.schemas';
import { HTTP_ROUTE_POLICY_METADATA } from '@platform/http/api/http-route-policy';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';

describe('AssetWriteController', () => {
  it('requires IT Admin before dispatching mutations', async () => {
    const register = { execute: jest.fn() };
    const update = { execute: jest.fn() };
    const getAsset = { execute: jest.fn() };
    const retire = { execute: jest.fn() };
    const controller = new AssetWriteController(
      register as never,
      update as never,
      getAsset as never,
      retire as never,
      {} as never,
      {} as never,
    );

    await expect(
      controller.create(
        { user: { userId: 'operator', role: 'OPERATOR' } },
        {
          name: 'Node',
          asset_type: 'NODE',
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(register.execute).not.toHaveBeenCalled();
  });

  it('maps the public Asset Type enum to the stable catalog ID', async () => {
    const register = {
      execute: jest.fn().mockResolvedValue({
        id: 'asset-1',
        name: 'Node',
        assetTypeId: 'type-node',
        assetModelId: undefined,
        serialNumber: undefined,
        lifecycleState: 'ACTIVE',
      }),
    };
    const controller = new AssetWriteController(
      register as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      controller.create(
        { user: { userId: 'admin-1', role: 'IT_ADMIN' } },
        { name: 'Node', asset_type: 'NODE' },
      ),
    ).resolves.toMatchObject({ id: 'asset-1', asset_type: 'NODE' });
    expect(register.execute).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Node', assetTypeId: 'type-node' }),
      { type: 'user', id: 'admin-1' },
    );
  });

  it('manually transitions maintenance state with maintenance:manage permission and audit source', async () => {
    const changeState = {
      requestMaintenanceStateChange: jest.fn().mockResolvedValue(undefined),
    };
    const getAsset = {
      execute: jest.fn().mockResolvedValue({
        id: 'asset-9',
        name: 'CRAC-01',
        lifecycleState: 'ACTIVE',
      }),
    };
    const controller = new AssetWriteController(
      {} as never,
      {} as never,
      getAsset as never,
      {} as never,
      {} as never,
      {} as never,
      changeState as never,
    );
    const handler = Object.getOwnPropertyDescriptor(
      AssetWriteController.prototype,
      'updateMaintenanceState',
    )?.value as object;
    expect(Reflect.getMetadata(HTTP_ROUTE_POLICY_METADATA, handler)).toEqual({
      kind: 'permissions',
      permissions: ['maintenance:manage'],
    });
    const res = await controller.updateMaintenanceState(
      {
        user: { userId: 'lead-1', role: 'OPERATOR' },
        requestId: 'req-unlock-1',
      },
      { asset_id: 'asset-9' },
      {
        target_state: 'ACTIVE',
        reason: 'Verified safe after abort',
        ticket_id: '42',
      },
    );
    expect(changeState.requestMaintenanceStateChange).toHaveBeenCalledWith(
      {
        assetId: 'asset-9',
        targetState: 'ACTIVE',
        reason: 'Verified safe after abort',
        source: { type: 'manual', ticketId: '42' },
      },
      { type: 'user', id: 'lead-1', context: { request_id: 'req-unlock-1' } },
    );
    expect(res).toMatchObject({
      id: 'asset-9',
      lifecycle_state: 'ACTIVE',
      ticket_id: '42',
    });
  });

  it('preserves omitted patch values and forwards explicit null clears', () => {
    expect(updateAssetSchema.parse({ name: 'Node A' })).toEqual({
      name: 'Node A',
    });
    expect(
      updateAssetSchema.parse({
        model_id: null,
        manufacturer_serial_number: null,
      }),
    ).toEqual({
      model_id: null,
      manufacturer_serial_number: null,
    });
    expect(() =>
      updateAssetSchema.parse({ asset_type_id: 'type-other' }),
    ).toThrow();
  });

  it('requires asset:manage on Asset mutation routes', () => {
    const createHandler = Object.getOwnPropertyDescriptor(
      AssetWriteController.prototype,
      'create',
    )?.value as object;
    const updateHandler = Object.getOwnPropertyDescriptor(
      AssetWriteController.prototype,
      'update',
    )?.value as object;
    const retireHandler = Object.getOwnPropertyDescriptor(
      AssetWriteController.prototype,
      'retire',
    )?.value as object;
    const unretireHandler = Object.getOwnPropertyDescriptor(
      AssetWriteController.prototype,
      'unretire',
    )?.value as object;
    expect(
      Reflect.getMetadata(HTTP_ROUTE_POLICY_METADATA, createHandler),
    ).toEqual({ kind: 'permissions', permissions: ['asset:manage'] });
    expect(
      Reflect.getMetadata(HTTP_ROUTE_POLICY_METADATA, updateHandler),
    ).toEqual({ kind: 'permissions', permissions: ['asset:manage'] });
    expect(
      Reflect.getMetadata(HTTP_ROUTE_POLICY_METADATA, retireHandler),
    ).toEqual({ kind: 'permissions', permissions: ['asset:manage'] });
    expect(
      Reflect.getMetadata(HTTP_ROUTE_POLICY_METADATA, unretireHandler),
    ).toEqual({ kind: 'permissions', permissions: ['asset:manage'] });
    expect(Reflect.getMetadata('__httpCode__', retireHandler)).toBe(204);
  });

  it('exposes Asset purge as a distinct protected DELETE route', () => {
    const handler = Object.getOwnPropertyDescriptor(
      AssetWriteController.prototype,
      'purge',
    )?.value as object | undefined;
    expect(handler).toBeDefined();
    if (!handler) return;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(':asset_id/purge');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(3);
    expect(Reflect.getMetadata(HTTP_ROUTE_POLICY_METADATA, handler)).toEqual({
      kind: 'permissions',
      permissions: ['asset:manage'],
    });
    expect(Reflect.getMetadata('__httpCode__', handler)).toBe(204);
  });

  it('requires an IT Admin and dispatches retirement by Asset ID', async () => {
    const retire = { execute: jest.fn().mockResolvedValue(undefined) };
    const controller = new AssetWriteController(
      {} as never,
      {} as never,
      {} as never,
      retire as never,
      {} as never,
      {} as never,
    );
    const assetId = '00000000-0000-4000-8000-000000000001';

    await expect(
      controller.retire(
        { user: { userId: 'operator', role: 'OPERATOR' } },
        { asset_id: assetId },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(retire.execute).not.toHaveBeenCalled();

    await expect(
      controller.retire(
        { user: { userId: 'admin-1', role: 'IT_ADMIN' } },
        { asset_id: assetId },
      ),
    ).resolves.toBeUndefined();
    expect(retire.execute).toHaveBeenCalledWith(assetId, {
      type: 'user',
      id: 'admin-1',
    });
  });

  it('requires an IT Admin and dispatches Asset restoration by ID', async () => {
    const unretire = { execute: jest.fn().mockResolvedValue(undefined) };
    const controller = new AssetWriteController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      unretire as never,
      {} as never,
    );
    const assetId = '00000000-0000-4000-8000-000000000001';

    await expect(
      controller.unretire(
        { user: { userId: 'admin-1', role: 'IT_ADMIN' } },
        { asset_id: assetId },
      ),
    ).resolves.toBeUndefined();
    expect(unretire.execute).toHaveBeenCalledWith(assetId, {
      type: 'user',
      id: 'admin-1',
    });
  });
});

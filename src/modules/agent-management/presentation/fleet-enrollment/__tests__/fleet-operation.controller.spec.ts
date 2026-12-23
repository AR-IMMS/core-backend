import { NotFoundException } from '@nestjs/common';
import type { AuthenticatedHumanContext } from '@modules/iam';
import type { FleetOperationsService } from '../../../application/fleet/fleet-operations.service';
import { FleetNotFoundError } from '../../../application/ports/fleet/fleet-errors';
import { FleetOperationController } from '../fleet-management.controllers';

describe('FleetOperationController', () => {
  const principal = {
    userId: 'admin-1',
    role: 'IT_ADMIN',
  } as AuthenticatedHumanContext;

  const request = { id: 'req-op-1' };

  test('maps COLLECTOR_RESTART operation via FleetOperationsService.getRestartOperation', async () => {
    const getRestartOperation = jest.fn().mockResolvedValue({
      operation_id: '55555555-5555-4555-8555-555555555555',
      operation_type: 'COLLECTOR_RESTART',
      agent_id: '11111111-1111-4111-8111-111111111111',
      status: 'VERIFIED_HEALTHY',
      previous_start_time_unix_nano: '1000',
      new_start_time_unix_nano: '2000',
      requested_at: '2026-12-23T00:00:00.000Z',
      verified_at: '2026-12-23T00:00:04.000Z',
    });
    const controller = new FleetOperationController({
      getRestartOperation,
    } as unknown as FleetOperationsService);

    const view = await controller.get(
      { operationId: '55555555-5555-4555-8555-555555555555' },
      principal,
      request,
    );

    expect(getRestartOperation).toHaveBeenCalledWith(
      '55555555-5555-4555-8555-555555555555',
      {
        actorId: 'admin-1',
        actorRole: 'IT_ADMIN',
        requestId: 'req-op-1',
      },
    );
    expect(view).toEqual({
      operation_id: '55555555-5555-4555-8555-555555555555',
      type: 'COLLECTOR_RESTART',
      agent_id: '11111111-1111-4111-8111-111111111111',
      target: {
        type: 'AGENT',
        id: '11111111-1111-4111-8111-111111111111',
      },
      status: 'VERIFIED_HEALTHY',
      previous_start_time: '1000',
      new_start_time: '2000',
      requested_at: '2026-12-23T00:00:00.000Z',
      completed_at: '2026-12-23T00:00:04.000Z',
      error: null,
    });
  });

  test('maps BINARY_UPGRADE operation with upgrade metadata', async () => {
    const getRestartOperation = jest.fn().mockResolvedValue({
      operation_id: '66666666-6666-4666-8666-666666666666',
      operation_type: 'BINARY_UPGRADE',
      agent_id: '11111111-1111-4111-8111-111111111111',
      status: 'FAILED',
      previous_start_time_unix_nano: '1000',
      new_start_time_unix_nano: '1000',
      requested_at: '2026-12-23T00:00:00.000Z',
      last_error: 'checksum mismatch',
      package_name: 'ar-imms-otelcol',
      previous_version: '0.2.2',
      target_version: '0.2.3',
      new_version: '0.2.2',
      package_status: 'INSTALL_FAILED',
      rolled_back: true,
    });
    const controller = new FleetOperationController({
      getRestartOperation,
    } as unknown as FleetOperationsService);

    const view = await controller.get(
      { operationId: '66666666-6666-4666-8666-666666666666' },
      principal,
      request,
    );

    expect(view).toEqual({
      operation_id: '66666666-6666-4666-8666-666666666666',
      type: 'BINARY_UPGRADE',
      agent_id: '11111111-1111-4111-8111-111111111111',
      target: {
        type: 'AGENT',
        id: '11111111-1111-4111-8111-111111111111',
      },
      status: 'FAILED',
      previous_start_time: '1000',
      new_start_time: '1000',
      requested_at: '2026-12-23T00:00:00.000Z',
      completed_at: null,
      error: { message: 'checksum mismatch' },
      upgrade: {
        package_name: 'ar-imms-otelcol',
        previous_version: '0.2.2',
        target_version: '0.2.3',
        new_version: '0.2.2',
        package_status: 'INSTALL_FAILED',
        rolled_back: true,
      },
    });
  });

  test('translates FleetNotFoundError to NotFoundException', async () => {
    const getRestartOperation = jest
      .fn()
      .mockRejectedValue(new FleetNotFoundError());
    const controller = new FleetOperationController({
      getRestartOperation,
    } as unknown as FleetOperationsService);

    await expect(
      controller.get(
        { operationId: '55555555-5555-4555-8555-555555555555' },
        principal,
        request,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

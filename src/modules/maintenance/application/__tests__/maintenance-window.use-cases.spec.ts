import { BadRequestException, ConflictException } from '@nestjs/common';
import type { OutboxWriterPort, UnitOfWorkPort } from '@platform/events';
import {
  deriveMaintenanceWindowStatus,
  validateMaintenanceWindowRange,
} from '../../domain/maintenance-window';
import {
  MaintenanceWindowUseCases,
  type MaintenanceWindowStorePort,
} from '../maintenance-window.use-cases';

describe('MaintenanceWindow domain and use cases', () => {
  it('derives lifecycle status from time range and cancelledAt', () => {
    const start = new Date('2026-12-28T10:00:00.000Z');
    const end = new Date('2026-12-28T12:00:00.000Z');
    expect(
      deriveMaintenanceWindowStatus(
        { startsAt: start, endsAt: end, cancelledAt: null },
        new Date('2026-12-28T09:59:59.000Z'),
      ),
    ).toBe('SCHEDULED');
    expect(
      deriveMaintenanceWindowStatus(
        { startsAt: start, endsAt: end, cancelledAt: null },
        new Date('2026-12-28T11:00:00.000Z'),
      ),
    ).toBe('ACTIVE');
    expect(
      deriveMaintenanceWindowStatus(
        { startsAt: start, endsAt: end, cancelledAt: null },
        new Date('2026-12-28T12:00:01.000Z'),
      ),
    ).toBe('COMPLETED');
    expect(
      deriveMaintenanceWindowStatus(
        { startsAt: start, endsAt: end, cancelledAt: start },
        new Date('2026-12-28T11:00:00.000Z'),
      ),
    ).toBe('CANCELLED');
    expect(validateMaintenanceWindowRange(end, start)).toBeTruthy();
  });

  it('creates and cancels windows while rejecting invalid ranges and double cancels', async () => {
    const records = new Map();
    const store: MaintenanceWindowStorePort = {
      create: jest.fn((r) => {
        records.set(r.windowId, r);
        return Promise.resolve(r);
      }),
      getById: jest.fn((id) => Promise.resolve(records.get(id) ?? null)),
      list: jest.fn(() => Promise.resolve([...records.values()])),
      update: jest.fn((r) => {
        records.set(r.windowId, r);
        return Promise.resolve(r);
      }),
    };
    const uow: UnitOfWorkPort = {
      run: async (fn) => fn({} as never),
    };
    const appendMock = jest.fn().mockResolvedValue(undefined);
    const outbox: OutboxWriterPort = { append: appendMock };

    const useCases = new MaintenanceWindowUseCases(store, uow, outbox);
    const now = Date.now();
    await expect(
      useCases.create({
        title: 'Bad',
        scopeType: 'RACK',
        scopeId: 'r-1',
        startsAt: new Date(now + 60_000),
        endsAt: new Date(now),
        actorId: 'u-1',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const created = await useCases.create({
      title: 'Rack upgrade',
      scopeType: 'RACK',
      scopeId: 'r-1',
      startsAt: new Date(now - 60_000),
      endsAt: new Date(now + 600_000),
      actorId: 'u-1',
    });
    const cancelled = await useCases.cancel({
      windowId: created.windowId,
      reason: 'Aborted',
      actorId: 'u-1',
    });
    expect(cancelled.cancelledAt).not.toBeNull();
    await expect(
      useCases.cancel({ windowId: created.windowId, actorId: 'u-1' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(appendMock).toHaveBeenCalledTimes(2);
  });
});

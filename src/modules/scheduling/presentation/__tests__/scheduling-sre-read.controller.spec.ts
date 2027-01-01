import type { ChangeFreezeUseCases } from '../../application/change-freeze.use-cases';
import type { MaintenanceWindowUseCases } from '../../application/maintenance-window.use-cases';
import { SchedulingSreReadController } from '../scheduling-sre-read.controller';

describe('SchedulingSreReadController', () => {
  it('enforces bounded default [now-7d, now+14d] window and caps resolved_asset_refs to 10', async () => {
    const manyRefs = Array.from({ length: 15 }, (_, i) => `asset:a-${i}`);
    const listWindows = jest.fn().mockResolvedValue({
      items: [
        {
          window_id: 'win-1',
          title: 'Rack A1 PDU patch',
          status: 'SCHEDULED',
          scope_type: 'RACK',
          scope_ids: ['rack-a1'],
          resolved_asset_refs: manyRefs,
          starts_at_utc: '2027-01-03T02:00:00.000Z',
          ends_at_utc: '2027-01-03T03:00:00.000Z',
          suppressed_alert_count: 2,
          incident_id: 'inc-1',
          ticket_id: 10,
        },
      ],
      nextCursor: null,
    });
    const listFreezes = jest.fn().mockResolvedValue({
      items: [
        {
          freeze_id: 'frz-1',
          title: 'Year-end freeze',
          reason: 'Peak traffic',
          status: 'ACTIVE',
          scope_type: 'SITE',
          scope_ids: ['site-1'],
          starts_at_utc: '2027-01-01T00:00:00.000Z',
          ends_at_utc: '2027-01-05T00:00:00.000Z',
        },
      ],
      nextCursor: null,
    });

    const controller = new SchedulingSreReadController(
      { list: listWindows } as unknown as MaintenanceWindowUseCases,
      { list: listFreezes } as unknown as ChangeFreezeUseCases,
    );

    const winRes = await controller.listWindows({} as never);
    const winArg = (
      listWindows.mock.calls as Array<
        [{ pageSize: number; fromUtc: Date; toUtc: Date }]
      >
    )[0][0];
    expect(winArg.pageSize).toBe(10);
    const spanDays =
      (winArg.toUtc.getTime() - winArg.fromUtc.getTime()) /
      (24 * 60 * 60 * 1000);
    expect(spanDays).toBeCloseTo(21, 1);
    expect(winRes.items[0].resolved_asset_refs).toHaveLength(10);
    expect(winRes.items[0].resolved_asset_count).toBe(15);

    const frzRes = await controller.listChangeFreezes({} as never);
    const frzArg = (
      listFreezes.mock.calls as Array<[{ status?: string }]>
    )[0][0];
    expect(frzArg.status).toBe('ACTIVE');
    expect(frzRes.items[0].freeze_id).toBe('frz-1');
  });
});

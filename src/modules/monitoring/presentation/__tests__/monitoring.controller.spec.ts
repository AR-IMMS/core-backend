import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  AlertIdempotencyConflictError,
  type IngestAlertsUseCase,
} from '../../application/ingest-alerts.use-case';
import type { ListAlertsUseCase } from '../../application/list-alerts.use-case';
import { MonitoringController } from '../monitoring.controller';
import { listAlertsQuerySchema } from '../monitoring.schemas';

describe('MonitoringController', () => {
  it('maps AlertIdempotencyConflictError to HTTP 409 ConflictException', async () => {
    const ingestAlerts = {
      execute: jest
        .fn()
        .mockRejectedValue(
          new AlertIdempotencyConflictError('idem-conflict-key'),
        ),
    } as unknown as IngestAlertsUseCase;
    const listAlerts = {} as ListAlertsUseCase;
    const controller = new MonitoringController(ingestAlerts, listAlerts);

    let caught: unknown;
    try {
      await controller.ingestGrafana(
        {
          status: 'firing',
          receiver: 'ar-imms-core-backend',
          alerts: [
            {
              status: 'firing',
              fingerprint: 'fp-conflict',
              startsAt: '2026-12-20T08:00:00Z',
              labels: { node_id: 'node-1' },
            },
          ],
        },
        'idem-conflict-key',
        { requestId: 'req-409' },
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ConflictException);
    expect((caught as ConflictException).getStatus()).toBe(409);
  });

  it('serializes suppression and location fields and validates sort/cursor/date range on listAlerts', async () => {
    const executeMock = jest.fn().mockResolvedValue({
      alerts: [
        {
          alertId: 'alt-1',
          source: 'grafana',
          fingerprint: 'fp-1',
          ruleUid: 'rule-1',
          signalClass: 'metric',
          assetRef: 'asset:node-1',
          linkStatus: 'LINKED',
          incidentId: null,
          suppressed: true,
          suppressionReason: 'MAINTENANCE',
          suppressionState: 'ASSET_MAINTENANCE',
          suppressedByWindowId: null,
          siteId: 'site-1',
          roomId: 'room-1',
          rackId: 'rack-a1',
          severity: 'HIGH',
          status: 'firing',
          startsAt: new Date('2026-12-22T10:00:00.000Z'),
          endsAt: null,
          lastSeenAt: new Date('2026-12-22T10:05:00.000Z'),
          occurrenceCount: 2,
          labels: { node_id: 'node-1' },
          auditSequence: 1,
        },
      ],
      nextCursorAlertId: 'alt-1',
      nextCursor: {
        sort: 'last_seen_at_desc',
        alertId: 'alt-1',
        timestamp: new Date('2026-12-22T10:05:00.000Z'),
      },
    });
    const controller = new MonitoringController(
      {} as IngestAlertsUseCase,
      { execute: executeMock } as unknown as ListAlertsUseCase,
    );

    const res = await controller.listAlerts({
      page_size: 20,
      suppression_state: 'ASSET_MAINTENANCE',
      site_id: 'site-1',
      room_id: 'room-1',
      rack_id: 'rack-a1',
      from: '2026-12-22T09:00:00Z',
      to: '2026-12-22T11:00:00Z',
      search: 'node-1',
      sort: 'last_seen_at_desc',
    });

    expect(executeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        suppressionState: 'ASSET_MAINTENANCE',
        siteId: 'site-1',
        roomId: 'room-1',
        rackId: 'rack-a1',
        search: 'node-1',
        sort: 'last_seen_at_desc',
      }),
    );
    expect(res.items[0]).toMatchObject({
      alert_id: 'alt-1',
      suppression_state: 'ASSET_MAINTENANCE',
      suppressed_by_window_id: null,
      site_id: 'site-1',
      room_id: 'room-1',
      rack_id: 'rack-a1',
    });
    const nextCursor =
      res.pagination.type === 'cursor' ? res.pagination.next_cursor : null;
    expect(nextCursor).toEqual(expect.any(String));

    await expect(
      controller.listAlerts({
        page_size: 20,
        from: '2026-12-22T12:00:00Z',
        to: '2026-12-22T11:00:00Z',
        sort: 'alert_id_asc',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      controller.listAlerts({
        page_size: 20,
        cursor: nextCursor!,
        sort: 'alert_id_asc',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('parses suppressed query filter safely and serializes suppression metadata', async () => {
    expect(listAlertsQuerySchema.parse({ suppressed: 'true' }).suppressed).toBe(
      true,
    );
    expect(
      listAlertsQuerySchema.parse({ suppressed: 'false' }).suppressed,
    ).toBe(false);
    expect(listAlertsQuerySchema.parse({}).suppressed).toBeUndefined();
    for (const invalid of ['1', '0', 'TRUE', '', 'foo', ['true']]) {
      expect(() =>
        listAlertsQuerySchema.parse({ suppressed: invalid }),
      ).toThrow();
    }

    const executeMock = jest.fn().mockResolvedValue({
      alerts: [
        {
          alertId: 'alt-sup-1',
          fingerprint: 'fp-sup-1',
          ruleUid: 'arimms_node_unreachable',
          signalClass: 'availability',
          assetRef: 'asset:srv-01',
          linkStatus: 'LINKED',
          suppressed: true,
          suppressionReason: 'MAINTENANCE',
          suppressionState: 'ASSET_MAINTENANCE',
          suppressedByWindowId: null,
          siteId: null,
          roomId: null,
          rackId: null,
          incidentId: null,
          severity: 'CRITICAL',
          status: 'firing',
          startsAt: new Date('2026-12-20T08:00:00.000Z'),
          endsAt: null,
          lastSeenAt: new Date('2026-12-20T08:05:00.000Z'),
          occurrenceCount: 2,
          labels: { node_id: 'srv-01' },
          auditSequence: 2,
        },
      ],
      nextCursorAlertId: null,
    });
    const listAlerts = {
      execute: executeMock,
    } as unknown as ListAlertsUseCase;
    const controller = new MonitoringController(
      {} as IngestAlertsUseCase,
      listAlerts,
    );

    const response = await controller.listAlerts({
      page_size: 20,
      suppressed: false,
      sort: 'alert_id_asc',
    });
    expect(executeMock).toHaveBeenCalledWith(
      expect.objectContaining({ suppressed: false }),
    );
    expect(response.items[0]).toMatchObject({
      alert_id: 'alt-sup-1',
      suppressed: true,
      suppression_reason: 'MAINTENANCE',
      incident_id: null,
    });
  });
});

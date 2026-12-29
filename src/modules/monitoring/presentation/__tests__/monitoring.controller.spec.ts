import { ConflictException } from '@nestjs/common';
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

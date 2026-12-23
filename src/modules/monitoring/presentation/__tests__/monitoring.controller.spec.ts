import { ConflictException } from '@nestjs/common';
import {
  AlertIdempotencyConflictError,
  type IngestAlertsUseCase,
} from '../../application/ingest-alerts.use-case';
import type { ListAlertsUseCase } from '../../application/list-alerts.use-case';
import { MonitoringController } from '../monitoring.controller';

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
});

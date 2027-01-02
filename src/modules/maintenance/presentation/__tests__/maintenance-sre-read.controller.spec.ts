import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MaintenanceActivityUseCases } from '../../application/maintenance-activity.use-cases';
import type { MaintenanceActivityRecord } from '../../domain/maintenance-activity';
import { MaintenanceSreReadController } from '../maintenance-sre-read.controller';
import { MaintenanceSreTokenGuard } from '../maintenance-sre-token.guard';

function makeContext(authorization?: string): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        headers: authorization ? { authorization } : {},
      }),
    }),
  } as unknown as ExecutionContext;
}

describe('MaintenanceSreTokenGuard', () => {
  it('fails closed when MONITORING_SRE_AGENT_TOKEN is unset', () => {
    const guard = new MaintenanceSreTokenGuard(new ConfigService({}));
    expect(() => guard.canActivate(makeContext('Bearer anything'))).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects wrong bearer tokens and accepts matching token', () => {
    const guard = new MaintenanceSreTokenGuard(
      new ConfigService({ MONITORING_SRE_AGENT_TOKEN: 'sre-secret-123' }),
    );
    expect(() => guard.canActivate(makeContext('Bearer wrong'))).toThrow(
      UnauthorizedException,
    );
    expect(guard.canActivate(makeContext('Bearer sre-secret-123'))).toBe(true);
  });
});

describe('MaintenanceSreReadController', () => {
  it('enforces default 30d lookback, page_size 10, and compact payload', async () => {
    const record: MaintenanceActivityRecord = {
      activityId: 'act-1',
      ticketId: 101,
      incidentId: 'inc-1',
      title: 'Check PG primary memory',
      description: 'Very long description omitted from compact summary',
      status: 'IN_PROGRESS',
      assetIds: ['asset-1'],
      requiresAssetLock: true,
      steps: [
        {
          stepId: 's1',
          title: 'Inspect logs',
          runbookRef: 'RB-1',
          status: 'COMPLETED',
          note: 'Huge verbose note omitted from compact summary',
          recordedBy: 'u1',
          recordedAt: new Date('2026-12-20T10:00:00.000Z'),
        },
        {
          stepId: 's2',
          title: 'Verify recovery',
          runbookRef: null,
          status: 'PENDING',
          note: null,
          recordedBy: null,
          recordedAt: null,
        },
      ],
      qrVerifications: [
        {
          verificationId: 'qr-1',
          assetId: 'asset-1',
          qrValue: 'QR-1',
          matched: true,
          resolvedTargetType: 'asset',
          resolvedTargetId: 'asset-1',
          verifiedBy: 'u1',
          verifiedAt: new Date('2026-12-20T10:00:00.000Z'),
        },
      ],
      evidenceRefs: [
        {
          evidenceId: 'ev-1',
          ref: 's3://bucket/photo.png',
          label: 'rack photo',
          mediaType: 'image/png',
          stepId: 's1',
          addedBy: 'u1',
          addedAt: new Date('2026-12-20T10:01:00.000Z'),
        },
      ],
      outcome: null,
      outcomeNote: null,
      abortReason: null,
      cancelReason: null,
      assignedTo: null,
      scheduleId: null,
      occurrenceId: null,
      maintenanceWindowId: 'win-1',
      scheduledStartAtUtc: null,
      scheduledEndAtUtc: null,
      dueAtUtc: null,
      createdBy: 'u1',
      startedBy: 'u1',
      completedBy: null,
      createdAt: new Date('2026-12-20T09:00:00.000Z'),
      startedAt: new Date('2026-12-20T09:30:00.000Z'),
      completedAt: null,
      updatedAt: new Date('2026-12-20T10:01:00.000Z'),
      auditSequence: 2,
    };

    const listMock = jest
      .fn()
      .mockResolvedValue({ activities: [record], nextCursorActivityId: null });
    const controller = new MaintenanceSreReadController({
      list: listMock,
    } as unknown as MaintenanceActivityUseCases);

    const res = await controller.list({} as never);
    expect(listMock).toHaveBeenCalledTimes(1);
    const arg = (
      listMock.mock.calls as Array<
        [{ pageSize: number; updatedFrom: Date; updatedTo: Date }]
      >
    )[0][0];
    expect(arg.pageSize).toBe(10);
    const diffDays =
      (arg.updatedTo.getTime() - arg.updatedFrom.getTime()) /
      (24 * 60 * 60 * 1000);
    expect(diffDays).toBeCloseTo(30, 1);

    expect(res.items[0]).toMatchObject({
      activity_id: 'act-1',
      step_progress: { completed: 1, total: 2 },
      qr_verified_count: 1,
      evidence_count: 1,
    });
    expect(res.items[0]).not.toHaveProperty('steps');
    expect(res.items[0]).not.toHaveProperty('evidence_refs');
  });
});

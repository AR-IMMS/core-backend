import {
  abortMaintenanceActivity,
  appendMaintenanceEvidenceRef,
  appendMaintenanceQrVerification,
  assertMaintenanceTransition,
  cancelMaintenanceActivity,
  completeMaintenanceActivity,
  isTerminalMaintenanceStatus,
  recordMaintenanceStep,
  startMaintenanceActivity,
  type MaintenanceActivityRecord,
} from '../maintenance-activity';
import {
  MaintenanceStateConflictError,
  MaintenanceStepNotFoundError,
} from '../maintenance.errors';

function plannedActivity(): MaintenanceActivityRecord {
  const now = new Date('2026-12-21T01:00:00Z');
  return {
    activityId: 'maint-1',
    ticketId: 42,
    incidentId: 'inc-9',
    title: 'Inspect CRAC-01 compressor',
    description: 'Check pressure and airflow',
    status: 'PLANNED',
    assetIds: ['asset-crac-01'],
    requiresAssetLock: true,
    steps: [
      {
        stepId: 'step-1',
        title: 'Verify bypass cooling is active',
        runbookRef: 'rb-rack-cooling-thermal',
        status: 'PENDING',
        note: null,
        recordedBy: null,
        recordedAt: null,
      },
    ],
    outcome: null,
    outcomeNote: null,
    abortReason: null,
    cancelReason: null,
    assignedTo: 'tech-1',
    scheduleId: null,
    occurrenceId: null,
    maintenanceWindowId: null,
    scheduledStartAtUtc: null,
    scheduledEndAtUtc: null,
    dueAtUtc: null,
    createdBy: 'op-1',
    startedBy: null,
    completedBy: null,
    createdAt: now,
    startedAt: null,
    completedAt: null,
    updatedAt: now,
    auditSequence: 1,
  };
}

describe('MaintenanceActivity domain state machine', () => {
  it('enforces exact approved transitions', () => {
    expect(() =>
      assertMaintenanceTransition('PLANNED', 'IN_PROGRESS'),
    ).not.toThrow();
    expect(() =>
      assertMaintenanceTransition('PLANNED', 'CANCELLED'),
    ).not.toThrow();
    expect(() =>
      assertMaintenanceTransition('IN_PROGRESS', 'COMPLETED'),
    ).not.toThrow();
    expect(() =>
      assertMaintenanceTransition('IN_PROGRESS', 'ABORTED'),
    ).not.toThrow();

    expect(() => assertMaintenanceTransition('PLANNED', 'COMPLETED')).toThrow(
      MaintenanceStateConflictError,
    );
    expect(() => assertMaintenanceTransition('PLANNED', 'ABORTED')).toThrow(
      MaintenanceStateConflictError,
    );
    expect(() =>
      assertMaintenanceTransition('IN_PROGRESS', 'CANCELLED'),
    ).toThrow(MaintenanceStateConflictError);
    expect(() =>
      assertMaintenanceTransition('COMPLETED', 'IN_PROGRESS'),
    ).toThrow(MaintenanceStateConflictError);
    expect(() => assertMaintenanceTransition('ABORTED', 'COMPLETED')).toThrow(
      MaintenanceStateConflictError,
    );
    expect(() =>
      assertMaintenanceTransition('CANCELLED', 'IN_PROGRESS'),
    ).toThrow(MaintenanceStateConflictError);
  });

  it('identifies terminal states accurately', () => {
    expect(isTerminalMaintenanceStatus('PLANNED')).toBe(false);
    expect(isTerminalMaintenanceStatus('IN_PROGRESS')).toBe(false);
    expect(isTerminalMaintenanceStatus('COMPLETED')).toBe(true);
    expect(isTerminalMaintenanceStatus('ABORTED')).toBe(true);
    expect(isTerminalMaintenanceStatus('CANCELLED')).toBe(true);
  });

  it('runs PLANNED -> IN_PROGRESS -> step record -> COMPLETED', () => {
    const base = plannedActivity();
    expect(() =>
      recordMaintenanceStep(
        base,
        'step-1',
        'COMPLETED',
        'before start',
        'tech-1',
        new Date('2026-12-21T01:05:00Z'),
      ),
    ).toThrow(MaintenanceStateConflictError);

    const started = startMaintenanceActivity(
      base,
      'tech-1',
      new Date('2026-12-21T01:10:00Z'),
    );
    expect(started.status).toBe('IN_PROGRESS');
    expect(started.startedBy).toBe('tech-1');

    expect(() =>
      recordMaintenanceStep(
        started,
        'missing-step',
        'COMPLETED',
        null,
        'tech-1',
        new Date('2026-12-21T01:12:00Z'),
      ),
    ).toThrow(MaintenanceStepNotFoundError);

    const stepped = recordMaintenanceStep(
      started,
      'step-1',
      'COMPLETED',
      'Bypass healthy',
      'tech-1',
      new Date('2026-12-21T01:15:00Z'),
    );
    expect(stepped.steps[0].status).toBe('COMPLETED');
    expect(stepped.steps[0].note).toBe('Bypass healthy');

    const completed = completeMaintenanceActivity(
      stepped,
      'RESOLVED_CONFIRMED',
      'Replaced valve',
      'tech-1',
      new Date('2026-12-21T01:30:00Z'),
    );
    expect(completed.status).toBe('COMPLETED');
    expect(completed.outcome).toBe('RESOLVED_CONFIRMED');
  });

  it('supports ABORTED from IN_PROGRESS and CANCELLED from PLANNED', () => {
    const base = plannedActivity();
    const cancelled = cancelMaintenanceActivity(
      base,
      'False alarm',
      new Date('2026-12-21T01:02:00Z'),
    );
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.cancelReason).toBe('False alarm');

    const started = startMaintenanceActivity(
      base,
      'tech-1',
      new Date('2026-12-21T01:05:00Z'),
    );
    const aborted = abortMaintenanceActivity(
      started,
      'Safety interlock triggered',
      new Date('2026-12-21T01:10:00Z'),
    );
    expect(aborted.status).toBe('ABORTED');
    expect(aborted.abortReason).toBe('Safety interlock triggered');
  });

  it('appends QR verifications and evidence refs only while IN_PROGRESS', () => {
    const base = plannedActivity();
    const now = new Date('2026-12-21T01:15:00Z');
    const qr = {
      verificationId: 'qr-1',
      assetId: 'asset-crac-01',
      qrValue: 'qr-token-1',
      matched: true,
      resolvedTargetType: 'asset' as const,
      resolvedTargetId: 'asset-crac-01',
      verifiedBy: 'tech-1',
      verifiedAt: now,
    };
    const ev = {
      evidenceId: 'ev-1',
      ref: 's3://bucket/photo.jpg',
      label: 'Rack photo',
      mediaType: 'image/jpeg',
      stepId: 'step-1',
      addedBy: 'tech-1',
      addedAt: now,
    };

    expect(() => appendMaintenanceQrVerification(base, qr)).toThrow(
      MaintenanceStateConflictError,
    );
    expect(() => appendMaintenanceEvidenceRef(base, ev)).toThrow(
      MaintenanceStateConflictError,
    );

    const started = startMaintenanceActivity(base, 'tech-1', now);
    const withQr = appendMaintenanceQrVerification(started, qr);
    expect(withQr.qrVerifications).toHaveLength(1);
    expect(withQr.qrVerifications?.[0].matched).toBe(true);

    expect(() =>
      appendMaintenanceEvidenceRef(withQr, { ...ev, stepId: 'missing-step' }),
    ).toThrow(MaintenanceStepNotFoundError);

    const withEv = appendMaintenanceEvidenceRef(withQr, ev);
    expect(withEv.evidenceRefs).toHaveLength(1);
    expect(withEv.evidenceRefs?.[0].ref).toBe('s3://bucket/photo.jpg');
  });
});

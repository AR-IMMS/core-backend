import {
  allAlertsResolved,
  assertTransition,
  canAcceptInvestigation,
  canCreateTicketDraft,
  completeInvestigationRun,
  deriveUnresolvedTargetKey,
  failInvestigationRun,
  maxSeverity,
  requestInvestigation,
  startInvestigation,
  type IncidentLinkedAlert,
  type IncidentRecord,
} from '../incident';
import { IncidentStateConflictError } from '../incident.errors';

describe('Incident domain rules', () => {
  it('enforces strict incident state transitions', () => {
    expect(() => assertTransition('CANDIDATE', 'OPEN')).not.toThrow();
    expect(() => assertTransition('CANDIDATE', 'DISMISSED')).not.toThrow();
    expect(() => assertTransition('OPEN', 'REMEDIATING')).not.toThrow();
    expect(() => assertTransition('OPEN', 'VERIFYING')).not.toThrow();
    expect(() => assertTransition('OPEN', 'RESOLVED')).not.toThrow();
    expect(() => assertTransition('INVESTIGATING', 'RESOLVED')).not.toThrow();
    expect(() => assertTransition('REMEDIATING', 'VERIFYING')).not.toThrow();
    expect(() => assertTransition('REMEDIATING', 'RESOLVED')).not.toThrow();
    expect(() => assertTransition('VERIFYING', 'RESOLVED')).not.toThrow();
    expect(() => assertTransition('RESOLVED', 'CLOSED')).not.toThrow();

    expect(() => assertTransition('CANDIDATE', 'RESOLVED')).toThrow(
      IncidentStateConflictError,
    );
    expect(() => assertTransition('DISMISSED', 'OPEN')).toThrow(
      IncidentStateConflictError,
    );
    expect(() => assertTransition('DISMISSED', 'RESOLVED')).toThrow(
      IncidentStateConflictError,
    );
    expect(() => assertTransition('VERIFYING', 'CLOSED')).toThrow(
      IncidentStateConflictError,
    );
    expect(() => assertTransition('CLOSED', 'OPEN')).toThrow(
      IncidentStateConflictError,
    );
    expect(() => assertTransition('CLOSED', 'RESOLVED')).toThrow(
      IncidentStateConflictError,
    );
  });

  it('guards investigation submission and ticket draft gates', () => {
    expect(canAcceptInvestigation('OPEN')).toBe(true);
    expect(canAcceptInvestigation('INVESTIGATING')).toBe(true);
    expect(canAcceptInvestigation('CANDIDATE')).toBe(false);
    expect(canAcceptInvestigation('CLOSED')).toBe(false);

    expect(canCreateTicketDraft('OPEN')).toBe(true);
    expect(canCreateTicketDraft('REMEDIATING')).toBe(true);
    expect(canCreateTicketDraft('CANDIDATE')).toBe(false);
    expect(canCreateTicketDraft('DISMISSED')).toBe(false);
    expect(canCreateTicketDraft('CLOSED')).toBe(false);
  });

  it('computes severity precedence, resolved check, and unresolved target key', () => {
    expect(maxSeverity('HIGH', 'CRITICAL')).toBe('CRITICAL');
    expect(maxSeverity('MEDIUM', 'LOW')).toBe('MEDIUM');

    const alerts: IncidentLinkedAlert[] = [
      {
        alertId: 'a1',
        fingerprint: 'fp1',
        ruleUid: 'rule-1',
        signalClass: 'metric',
        assetRef: 'workload:edge-worker',
        linkStatus: 'LINKED',
        severity: 'HIGH',
        status: 'resolved',
        startsAt: new Date('2026-12-12T10:00:00Z'),
        endsAt: new Date('2026-12-12T10:05:00Z'),
        lastSeenAt: new Date('2026-12-12T10:05:00Z'),
        occurrenceCount: 1,
        labels: {},
      },
    ];
    expect(allAlertsResolved(alerts)).toBe(true);
    expect(allAlertsResolved([])).toBe(false);

    expect(
      deriveUnresolvedTargetKey(
        'rule-cpu',
        { host_name: 'Ghost-Node-01' },
        'fp-1',
      ),
    ).toBe('rule-cpu::ghost-node-01');
  });

  it('tracks investigation run lifecycle (request -> start -> complete / fail)', () => {
    const base: IncidentRecord = {
      incidentId: 'inc-1',
      title: 'Test incident',
      status: 'OPEN',
      severity: 'HIGH',
      derivedSeverity: 'HIGH',
      severityOverridden: false,
      siteId: 'site-dc-main',
      roomId: 'room-hall-a',
      rootAssetRef: 'workload:edge-worker',
      assetRefs: ['workload:edge-worker'],
      targetKeys: ['rule-1::edge-worker'],
      alerts: [],
      investigations: [],
      investigationRuns: [],
      maintenanceActivityIds: [],
      ticketId: null,
      recoveryObserved: false,
      dismissReason: null,
      resolutionSummary: null,
      closureNote: null,
      openedAt: new Date('2026-12-12T10:00:00Z'),
      lastAlertAt: new Date('2026-12-12T10:00:00Z'),
      updatedAt: new Date('2026-12-12T10:00:00Z'),
      auditSequence: 1,
    };

    const requested = requestInvestigation(
      base,
      'inv-1',
      new Date('2026-12-12T10:00:05Z'),
    );
    expect(requested.investigationRuns[0].status).toBe('REQUESTED');

    const started = startInvestigation(
      requested,
      'inv-1',
      new Date('2026-12-12T10:00:06Z'),
    );
    expect(started.skipped).toBe(false);
    expect(started.incident.status).toBe('INVESTIGATING');
    expect(started.incident.investigationRuns[0].status).toBe('RUNNING');

    const completed = completeInvestigationRun(
      started.incident,
      'inv-1',
      new Date('2026-12-12T10:00:30Z'),
    );
    expect(completed.investigationRuns[0].status).toBe('COMPLETED');

    // Failure after COMPLETED does not overwrite COMPLETED
    const afterCompleteFail = failInvestigationRun(
      completed,
      'inv-1',
      'TIMED_OUT',
      new Date('2026-12-12T10:03:00Z'),
    );
    expect(afterCompleteFail.updated).toBe(false);

    // Non-OPEN/INVESTIGATING is skipped
    const closed: IncidentRecord = { ...base, status: 'CLOSED' };
    expect(
      startInvestigation(closed, 'inv-2', new Date('2026-12-12T10:01:00Z'))
        .skipped,
    ).toBe(true);
  });
});

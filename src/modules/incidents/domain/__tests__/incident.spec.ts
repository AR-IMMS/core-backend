import {
  allAlertsResolved,
  assertTransition,
  canAcceptInvestigation,
  canCreateTicketDraft,
  deriveUnresolvedTargetKey,
  maxSeverity,
  type IncidentLinkedAlert,
} from '../incident';
import { IncidentStateConflictError } from '../incident.errors';

describe('Incident domain rules', () => {
  it('enforces strict incident state transitions', () => {
    expect(() => assertTransition('CANDIDATE', 'OPEN')).not.toThrow();
    expect(() => assertTransition('CANDIDATE', 'DISMISSED')).not.toThrow();
    expect(() => assertTransition('OPEN', 'REMEDIATING')).not.toThrow();
    expect(() => assertTransition('OPEN', 'VERIFYING')).not.toThrow();
    expect(() => assertTransition('REMEDIATING', 'VERIFYING')).not.toThrow();
    expect(() => assertTransition('VERIFYING', 'RESOLVED')).not.toThrow();
    expect(() => assertTransition('RESOLVED', 'CLOSED')).not.toThrow();

    expect(() => assertTransition('CANDIDATE', 'RESOLVED')).toThrow(
      IncidentStateConflictError,
    );
    expect(() => assertTransition('DISMISSED', 'OPEN')).toThrow(
      IncidentStateConflictError,
    );
    expect(() => assertTransition('VERIFYING', 'CLOSED')).toThrow(
      IncidentStateConflictError,
    );
    expect(() => assertTransition('CLOSED', 'OPEN')).toThrow(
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
});

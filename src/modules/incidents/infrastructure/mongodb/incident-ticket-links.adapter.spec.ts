import type { IncidentRecord } from '../../domain/incident';
import type { IncidentStorePort } from '../../application/incident-store.port';
import { IncidentTicketLinksAdapter } from './incident-ticket-links.adapter';

function incidentWithStatus(status: IncidentRecord['status']): IncidentRecord {
  const now = new Date('2026-12-21T01:00:00Z');
  return {
    incidentId: 'inc-link-1',
    title: 'Node down',
    status,
    severity: 'HIGH',
    derivedSeverity: 'HIGH',
    severityOverridden: false,
    siteId: 'site-1',
    roomId: 'room-1',
    rootAssetRef: 'asset:node-1',
    assetRefs: ['asset:node-1'],
    targetKeys: [],
    alerts: [],
    investigations: [],
    investigationRuns: [],
    maintenanceActivityIds: [],
    ticketId: null,
    recoveryObserved: false,
    dismissReason: null,
    resolutionSummary: null,
    closureNote: null,
    openedAt: now,
    lastAlertAt: now,
    updatedAt: now,
    auditSequence: 1,
  };
}

describe('IncidentTicketLinksAdapter', () => {
  it('keeps historical confirmed Incidents visible while blocking CANDIDATE and DISMISSED', async () => {
    const findById = jest.fn();
    const store = { findById } as unknown as IncidentStorePort;
    const adapter = new IncidentTicketLinksAdapter(store);

    for (const status of [
      'OPEN',
      'INVESTIGATING',
      'REMEDIATING',
      'VERIFYING',
      'RESOLVED',
      'CLOSED',
    ] as const) {
      findById.mockResolvedValueOnce(incidentWithStatus(status));
      await expect(
        adapter.linkedIncidentVisible('op-1', 'inc-link-1'),
      ).resolves.toBe(true);
    }

    for (const status of ['CANDIDATE', 'DISMISSED'] as const) {
      findById.mockResolvedValueOnce(incidentWithStatus(status));
      await expect(
        adapter.linkedIncidentVisible('op-1', 'inc-link-1'),
      ).resolves.toBe(false);
    }

    findById.mockResolvedValueOnce(incidentWithStatus('RESOLVED'));
    await expect(adapter.confirmedIncident('op-1', 'inc-link-1')).resolves.toBe(
      false,
    );
  });

  it('delegates attachTicket to IncidentLifecycleUseCases when wired', async () => {
    const attachTicket = jest.fn().mockResolvedValue(undefined);
    const store = { findById: jest.fn() } as unknown as IncidentStorePort;
    const adapter = new IncidentTicketLinksAdapter(store, {
      attachTicket,
    } as never);

    await adapter.attachTicket('inc-link-1', 42, { type: 'user', id: 'op-1' });
    expect(attachTicket).toHaveBeenCalledWith('inc-link-1', 42, {
      type: 'user',
      id: 'op-1',
    });
  });
});

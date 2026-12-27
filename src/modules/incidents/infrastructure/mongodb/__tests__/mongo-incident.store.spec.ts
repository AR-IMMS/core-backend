import { MongoIncidentStore } from '../mongo-incident.store';

function createIncidentQueryChain(result: unknown) {
  return {
    session: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(result),
  };
}

describe('MongoIncidentStore queries', () => {
  it('combines search $or and severity_desc keyset cursor via $and', async () => {
    const opened = new Date('2026-12-22T10:00:00.000Z');
    const queryChain = createIncidentQueryChain([
      {
        incidentId: 'inc-2',
        title: 'CPU high',
        status: 'CANDIDATE',
        severity: 'CRITICAL',
        derivedSeverity: 'CRITICAL',
        severityOverridden: false,
        siteId: 'site-1',
        roomId: 'room-1',
        rackId: 'rack-a1',
        rootAssetRef: 'asset:node-2',
        assetRefs: ['asset:node-2'],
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
        openedAt: opened,
        lastAlertAt: opened,
        updatedAt: opened,
        auditSequence: 1,
      },
    ]);
    const findMock = jest.fn().mockReturnValue(queryChain);
    const store = new MongoIncidentStore(
      { find: findMock } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const page = await store.listIncidents({
      pageSize: 10,
      roomId: 'room-1',
      rackId: 'rack-a1',
      from: new Date('2026-12-22T09:00:00.000Z'),
      to: new Date('2026-12-22T11:00:00.000Z'),
      search: 'cpu+high',
      sort: 'severity_desc',
      cursor: {
        sort: 'severity_desc',
        incidentId: 'inc-3',
        timestamp: opened,
        severityRank: 4,
      },
    });

    expect(findMock).toHaveBeenCalledWith({
      $and: [
        { roomId: 'room-1' },
        { rackId: 'rack-a1' },
        {
          openedAt: {
            $gte: new Date('2026-12-22T09:00:00.000Z'),
            $lte: new Date('2026-12-22T11:00:00.000Z'),
          },
        },
        {
          $or: [
            { incidentId: { $regex: 'cpu\\+high', $options: 'i' } },
            { title: { $regex: 'cpu\\+high', $options: 'i' } },
            { rootAssetRef: { $regex: 'cpu\\+high', $options: 'i' } },
            { assetRefs: { $regex: 'cpu\\+high', $options: 'i' } },
          ],
        },
        {
          $or: [
            { severityRank: { $lt: 4 } },
            { severityRank: 4, openedAt: { $lt: opened } },
            {
              severityRank: 4,
              openedAt: opened,
              incidentId: { $lt: 'inc-3' },
            },
          ],
        },
      ],
    });
    expect(queryChain.sort).toHaveBeenCalledWith({
      severityRank: -1,
      openedAt: -1,
      incidentId: -1,
    });
    expect(page.incidents[0]?.rackId).toBe('rack-a1');
    expect(page.nextCursor).toBeNull();
  });

  it('lists ticket drafts sorted by newest createdAt first', async () => {
    const created = new Date('2026-12-22T10:05:00.000Z');
    const draftChain = createIncidentQueryChain([
      {
        draftId: 'draft-1',
        revision: '1',
        incidentId: 'inc-101',
        title: 'Draft title',
        description: 'Draft desc',
        assetIds: ['node-1'],
        createdAt: created,
      },
    ]);
    const findDraftsMock = jest.fn().mockReturnValue(draftChain);
    const store = new MongoIncidentStore(
      {} as never,
      { find: findDraftsMock } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const drafts = await store.listTicketDraftsByIncident('inc-101', 25);
    expect(findDraftsMock).toHaveBeenCalledWith({ incidentId: 'inc-101' });
    expect(draftChain.sort).toHaveBeenCalledWith({ createdAt: -1 });
    expect(draftChain.limit).toHaveBeenCalledWith(25);
    expect(drafts).toEqual([
      {
        draftId: 'draft-1',
        revision: '1',
        incidentId: 'inc-101',
        title: 'Draft title',
        description: 'Draft desc',
        assetIds: ['node-1'],
        createdAt: created,
      },
    ]);
  });
});

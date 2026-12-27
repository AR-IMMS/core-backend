import { MongoMonitoringAlertStore } from '../mongo-monitoring-alert.store';

function createAlertQueryChain(result: unknown) {
  const chain = {
    session: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(result),
  };
  return chain;
}

describe('MongoMonitoringAlertStore.listAlerts', () => {
  it('combines search $or and keyset cursor $or via $and without overwriting either', async () => {
    const t1 = new Date('2026-12-22T10:05:00.000Z');
    const t2 = new Date('2026-12-22T10:00:00.000Z');
    const queryChain = createAlertQueryChain([
      {
        alertId: 'alt-2',
        source: 'grafana',
        fingerprint: 'fp-2',
        ruleUid: 'rule-2',
        signalClass: 'metric',
        assetRef: 'asset:node-2',
        linkStatus: 'LINKED',
        incidentId: null,
        suppressionState: 'ASSET_MAINTENANCE',
        suppressedByWindowId: null,
        siteId: 'site-1',
        roomId: 'room-1',
        rackId: 'rack-a1',
        severity: 'HIGH',
        status: 'firing',
        startsAt: t2,
        endsAt: null,
        lastSeenAt: t2,
        occurrenceCount: 1,
        labels: {},
        auditSequence: 1,
      },
      {
        alertId: 'alt-1',
        source: 'grafana',
        fingerprint: 'fp-1',
        ruleUid: 'rule-1',
        signalClass: 'metric',
        assetRef: 'asset:node-1',
        linkStatus: 'LINKED',
        incidentId: null,
        suppressionState: 'ASSET_MAINTENANCE',
        suppressedByWindowId: null,
        siteId: 'site-1',
        roomId: 'room-1',
        rackId: 'rack-a1',
        severity: 'HIGH',
        status: 'firing',
        startsAt: t1,
        endsAt: null,
        lastSeenAt: t1,
        occurrenceCount: 1,
        labels: {},
        auditSequence: 1,
      },
    ]);
    const findMock = jest.fn().mockReturnValue(queryChain);
    const store = new MongoMonitoringAlertStore(
      { find: findMock } as never,
      {} as never,
    );

    const page = await store.listAlerts({
      pageSize: 1,
      suppressionState: 'ASSET_MAINTENANCE',
      siteId: 'site-1',
      roomId: 'room-1',
      rackId: 'rack-a1',
      from: new Date('2026-12-22T09:00:00.000Z'),
      to: new Date('2026-12-22T11:00:00.000Z'),
      search: 'node.[1]',
      sort: 'last_seen_at_desc',
      cursor: {
        sort: 'last_seen_at_desc',
        alertId: 'alt-3',
        timestamp: t1,
      },
    });

    expect(findMock).toHaveBeenCalledWith({
      $and: [
        { suppressionState: 'ASSET_MAINTENANCE' },
        { siteId: 'site-1' },
        { roomId: 'room-1' },
        { rackId: 'rack-a1' },
        {
          startsAt: {
            $gte: new Date('2026-12-22T09:00:00.000Z'),
            $lte: new Date('2026-12-22T11:00:00.000Z'),
          },
        },
        {
          $or: [
            { alertId: { $regex: 'node\\.\\[1\\]', $options: 'i' } },
            { fingerprint: { $regex: 'node\\.\\[1\\]', $options: 'i' } },
            { ruleUid: { $regex: 'node\\.\\[1\\]', $options: 'i' } },
            { assetRef: { $regex: 'node\\.\\[1\\]', $options: 'i' } },
          ],
        },
        {
          $or: [
            { lastSeenAt: { $lt: t1 } },
            { lastSeenAt: t1, alertId: { $lt: 'alt-3' } },
          ],
        },
      ],
    });
    expect(queryChain.sort).toHaveBeenCalledWith({
      lastSeenAt: -1,
      alertId: -1,
    });
    expect(page.alerts).toHaveLength(1);
    expect(page.nextCursor).toEqual({
      sort: 'last_seen_at_desc',
      alertId: 'alt-2',
      timestamp: t2,
    });
  });
});

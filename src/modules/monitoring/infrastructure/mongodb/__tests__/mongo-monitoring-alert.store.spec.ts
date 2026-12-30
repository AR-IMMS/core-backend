import type { UnitOfWorkContext } from '@platform/events';
import type { UpsertAlertInput } from '../../../application/monitoring-alert-store.port';
import { MongoMonitoringAlertStore } from '../mongo-monitoring-alert.store';
import type { MonitoringAlertEntry } from '../monitoring-alert.schema';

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

const NOW = new Date('2026-12-20T08:00:00.000Z');
const DUMMY_CONTEXT = {} as UnitOfWorkContext;

function makeQuery<TResult>(result: TResult) {
  const query = {
    sort: jest.fn().mockReturnThis(),
    session: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(result) }),
    exec: jest.fn().mockResolvedValue(result),
  };
  return query;
}

function makeDoc(
  overrides: Partial<MonitoringAlertEntry> = {},
): MonitoringAlertEntry {
  return {
    alertId: 'alt-1',
    source: 'grafana',
    fingerprint: 'fp-1',
    ruleUid: 'rule-1',
    signalClass: 'availability',
    assetRef: 'asset:srv-01',
    linkStatus: 'LINKED',
    incidentId: null,
    severity: 'CRITICAL',
    status: 'firing',
    startsAt: NOW,
    endsAt: null,
    lastSeenAt: NOW,
    occurrenceCount: 1,
    labels: { node_id: 'srv-01' },
    auditSequence: 1,
    ...overrides,
  };
}

function makeInput(
  overrides: Partial<UpsertAlertInput> = {},
): UpsertAlertInput {
  return {
    alertId: 'alt-new',
    source: 'grafana',
    fingerprint: 'fp-1',
    ruleUid: 'rule-1',
    signalClass: 'availability',
    assetRef: 'asset:srv-01',
    linkStatus: 'LINKED',
    suppressed: false,
    suppressionReason: null,
    suppressionState: 'NONE',
    suppressedByWindowId: null,
    siteId: null,
    roomId: null,
    rackId: null,
    incidentId: null,
    severity: 'CRITICAL',
    status: 'firing',
    startsAt: NOW,
    endsAt: null,
    lastSeenAt: NOW,
    labels: { node_id: 'srv-01' },
    ...overrides,
  };
}

describe('MongoMonitoringAlertStore', () => {
  it('separates suppressed and unsuppressed alert deduplication queries', async () => {
    const findOne = jest
      .fn()
      .mockReturnValueOnce(makeQuery(null))
      .mockReturnValueOnce(makeQuery(makeDoc({ alertId: 'alt-legacy' })));
    const create = jest.fn().mockResolvedValue([
      makeDoc({
        alertId: 'alt-sup-1',
        suppressed: true,
        suppressionReason: 'MAINTENANCE',
      }),
    ]);
    const findOneAndUpdate = jest
      .fn()
      .mockReturnValue(
        makeQuery(makeDoc({ alertId: 'alt-legacy', occurrenceCount: 2 })),
      );

    const store = new MongoMonitoringAlertStore(
      { find: jest.fn(), findOne, findOneAndUpdate, create },
      { findOne: jest.fn(), create: jest.fn() },
    );

    const supResult = await store.upsertAlert(
      makeInput({
        alertId: 'alt-sup-1',
        suppressed: true,
        suppressionReason: 'MAINTENANCE',
      }),
      DUMMY_CONTEXT,
    );
    expect(findOne).toHaveBeenNthCalledWith(1, {
      fingerprint: 'fp-1',
      status: 'firing',
      suppressed: true,
    });
    expect(supResult.deduplicated).toBe(false);
    expect(supResult.alert.suppressed).toBe(true);
    expect(supResult.alert.suppressionReason).toBe('MAINTENANCE');

    const activeResult = await store.upsertAlert(makeInput(), DUMMY_CONTEXT);
    expect(findOne).toHaveBeenNthCalledWith(2, {
      fingerprint: 'fp-1',
      status: 'firing',
      suppressed: { $ne: true },
    });
    expect(activeResult.deduplicated).toBe(true);
    expect(activeResult.alert.suppressed).toBe(false);
    expect(activeResult.alert.suppressionReason).toBeNull();
  });

  it('resolveSuppressedAlert returns null when absent and resolves existing suppressed alert', async () => {
    const findOneAbsent = jest
      .fn()
      .mockReturnValueOnce(makeQuery(null))
      .mockReturnValueOnce(makeQuery(null));
    const findOneAndUpdateAbsent = jest.fn();
    const storeAbsent = new MongoMonitoringAlertStore(
      {
        find: jest.fn(),
        findOne: findOneAbsent,
        findOneAndUpdate: findOneAndUpdateAbsent,
        create: jest.fn(),
      },
      { findOne: jest.fn(), create: jest.fn() },
    );

    await expect(
      storeAbsent.resolveSuppressedAlert(
        makeInput({ status: 'resolved', suppressed: true, endsAt: NOW }),
        DUMMY_CONTEXT,
      ),
    ).resolves.toBeNull();
    expect(findOneAndUpdateAbsent).not.toHaveBeenCalled();

    const findOnePresent = jest.fn().mockReturnValueOnce(
      makeQuery(
        makeDoc({
          alertId: 'alt-sup-1',
          suppressed: true,
          suppressionReason: 'MAINTENANCE',
        }),
      ),
    );
    const findOneAndUpdatePresent = jest.fn().mockReturnValue(
      makeQuery(
        makeDoc({
          alertId: 'alt-sup-1',
          status: 'resolved',
          endsAt: NOW,
          suppressed: true,
          suppressionReason: 'MAINTENANCE',
          occurrenceCount: 2,
        }),
      ),
    );
    const storePresent = new MongoMonitoringAlertStore(
      {
        find: jest.fn(),
        findOne: findOnePresent,
        findOneAndUpdate: findOneAndUpdatePresent,
        create: jest.fn(),
      },
      { findOne: jest.fn(), create: jest.fn() },
    );

    const resolved = await storePresent.resolveSuppressedAlert(
      makeInput({ status: 'resolved', suppressed: true, endsAt: NOW }),
      DUMMY_CONTEXT,
    );
    expect(findOnePresent).toHaveBeenCalledWith({
      fingerprint: 'fp-1',
      status: 'firing',
      suppressed: true,
    });
    expect(resolved?.status).toBe('resolved');
    expect(resolved?.suppressed).toBe(true);
    expect(resolved?.occurrenceCount).toBe(2);
  });
});

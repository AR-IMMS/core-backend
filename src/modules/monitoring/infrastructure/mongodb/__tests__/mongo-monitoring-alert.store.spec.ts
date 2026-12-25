import type { UnitOfWorkContext } from '@platform/events';
import type { UpsertAlertInput } from '../../../application/monitoring-alert-store.port';
import { MongoMonitoringAlertStore } from '../mongo-monitoring-alert.store';
import type { MonitoringAlertEntry } from '../monitoring-alert.schema';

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

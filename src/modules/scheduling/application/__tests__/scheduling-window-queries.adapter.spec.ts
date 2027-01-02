import type { UnitOfWorkContext } from '@platform/events';
import type { SchedulingStorePort } from '../scheduling-store.port';
import { SchedulingWindowQueriesAdapter } from '../scheduling-window-queries.adapter';

describe('SchedulingWindowQueriesAdapter', () => {
  it('delegates recordSuppressedAlerts to store.incrementSuppressedAlertCount when count > 0', async () => {
    const incrementSuppressedAlertCount = jest
      .fn<Promise<void>, [string, number, UnitOfWorkContext?]>()
      .mockResolvedValue(undefined);
    const store = {
      incrementSuppressedAlertCount,
    } as unknown as SchedulingStorePort;
    const adapter = new SchedulingWindowQueriesAdapter(store);
    const ctx = { id: 'tx-1' } as unknown as UnitOfWorkContext;

    await adapter.recordSuppressedAlerts('win-1', 0, ctx);
    expect(incrementSuppressedAlertCount).not.toHaveBeenCalled();

    await adapter.recordSuppressedAlerts('win-1', 3, ctx);
    expect(incrementSuppressedAlertCount).toHaveBeenCalledWith('win-1', 3, ctx);
  });
});

import { Logger } from '@nestjs/common';
import { OutboxRelayService } from '@platform/events';
import type { OutboxRelayRunResult } from '@platform/events';

import { OutboxRelayScheduler } from '../outbox-relay.scheduler';

const EMPTY_RUN_RESULT: OutboxRelayRunResult = {
  claimed: 0,
  delivered: 0,
  failed: 0,
};

describe('OutboxRelayScheduler', () => {
  beforeEach(() => jest.useFakeTimers());

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  /** It processes a pass on bootstrap, backs off when idle, and stops on shutdown. */
  test('runs immediately, backs off when idle, and stops after shutdown', async () => {
    const relay = createRelay();
    const scheduler = new OutboxRelayScheduler(
      relay as unknown as OutboxRelayService,
    );

    scheduler.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    expect(relay.runOnce).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(2_000);
    expect(relay.runOnce).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(4_000);
    expect(relay.runOnce).toHaveBeenCalledTimes(3);

    await jest.advanceTimersByTimeAsync(5_000);
    expect(relay.runOnce).toHaveBeenCalledTimes(4);

    await jest.advanceTimersByTimeAsync(5_000);
    expect(relay.runOnce).toHaveBeenCalledTimes(5);

    await scheduler.onApplicationShutdown();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(relay.runOnce).toHaveBeenCalledTimes(5);
  });

  /** It resets the polling interval back to 1s as soon as work is claimed. */
  test('resets backoff to min interval when facts are claimed', async () => {
    const relay = createRelay();
    relay.runOnce
      .mockResolvedValueOnce(EMPTY_RUN_RESULT)
      .mockResolvedValueOnce({ claimed: 2, delivered: 2, failed: 0 })
      .mockResolvedValue(EMPTY_RUN_RESULT);
    const scheduler = new OutboxRelayScheduler(
      relay as unknown as OutboxRelayService,
    );

    scheduler.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    expect(relay.runOnce).toHaveBeenCalledTimes(1);

    // Idle -> 2s wait -> claims 2 -> resets to 1s
    await jest.advanceTimersByTimeAsync(2_000);
    expect(relay.runOnce).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(1_000);
    expect(relay.runOnce).toHaveBeenCalledTimes(3);

    await scheduler.onApplicationShutdown();
  });

  /** It skips timer ticks while a previous pass is still processing. */
  test('does not overlap relay passes', async () => {
    let finishFirstPass: (result: OutboxRelayRunResult) => void = () =>
      undefined;
    const firstPass = new Promise<OutboxRelayRunResult>((resolve) => {
      finishFirstPass = resolve;
    });
    const relay = createRelay();
    relay.runOnce.mockReturnValueOnce(firstPass);
    const scheduler = new OutboxRelayScheduler(
      relay as unknown as OutboxRelayService,
    );

    scheduler.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(3_000);
    expect(relay.runOnce).toHaveBeenCalledTimes(1);

    finishFirstPass(EMPTY_RUN_RESULT);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(relay.runOnce).toHaveBeenCalledTimes(2);
    await scheduler.onApplicationShutdown();
  });

  /** It logs a failed infrastructure pass without stopping future relay attempts. */
  test('continues polling after a relay pass throws', async () => {
    const loggerError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const relay = createRelay();
    relay.runOnce
      .mockRejectedValueOnce(new Error('Mongo unavailable'))
      .mockResolvedValue(EMPTY_RUN_RESULT);
    const scheduler = new OutboxRelayScheduler(
      relay as unknown as OutboxRelayService,
    );

    scheduler.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(2_000);

    expect(loggerError).toHaveBeenCalledWith(
      'Outbox relay pass failed: Mongo unavailable',
      expect.any(String),
    );
    expect(relay.runOnce).toHaveBeenCalledTimes(2);
    await scheduler.onApplicationShutdown();
  });

  /** It logs structured delivery failure diagnostics when a pass reports failed attempts. */
  test('logs structured failure details when relay reports failed attempts', async () => {
    const loggerWarn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const relay = createRelay();
    relay.runOnce
      .mockResolvedValueOnce({
        claimed: 1,
        delivered: 0,
        failed: 1,
        failures: [
          {
            consumerId: 'audit',
            factId: 'fact-42',
            eventType: 'fleet.agent.uninstalled',
            attemptCount: 2,
            errorCode: 'DELIVERY_FAILED',
            errorName: 'Error',
            terminal: false,
          },
        ],
      })
      .mockResolvedValue(EMPTY_RUN_RESULT);
    const scheduler = new OutboxRelayScheduler(
      relay as unknown as OutboxRelayService,
    );

    scheduler.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);

    expect(loggerWarn).toHaveBeenCalledWith(
      'Outbox relay pass completed with 1 failed delivery attempt(s)',
    );
    expect(loggerWarn).toHaveBeenCalledWith(
      'Outbox delivery failure consumer=audit eventType=fleet.agent.uninstalled factId=fact-42 attempt=2 code=DELIVERY_FAILED errorName=Error terminal=false',
    );
    await scheduler.onApplicationShutdown();
  });
});

function createRelay() {
  return {
    runOnce: jest
      .fn<Promise<OutboxRelayRunResult>, []>()
      .mockResolvedValue({ ...EMPTY_RUN_RESULT }),
  };
}

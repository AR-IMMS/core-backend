import { describe, expect, it, jest } from '@jest/globals';
import * as restate from '@restatedev/restate-sdk';
import type { MaintenanceWindowUseCases } from '../../../application/maintenance-window.use-cases';
import { MaintenanceWindowWorkflow } from '../maintenance-window.workflow';

function makeFakeContext(nowMs: number) {
  const sleepCalls: Array<{ milliseconds: number }> = [];
  const state = new Map<string, unknown>();

  const promiseHandle = {
    get: () => ({
      map: (mapper: (v: unknown) => unknown) => ({
        kind: 'promise',
        mapper,
      }),
    }),
  };

  const ctx = {
    date: { now: jest.fn(() => Promise.resolve(nowMs)) },
    sleep: jest.fn((opts: { milliseconds: number }) => {
      sleepCalls.push(opts);
      return {
        map: (mapper: (v: unknown) => unknown) => ({
          kind: 'timer',
          mapper,
        }),
      };
    }),
    run: jest.fn((_name: string, fn: () => Promise<unknown>) => fn()),
    get: jest.fn(<T>(key: string) =>
      Promise.resolve(state.get(key) as T | null),
    ),
    set: jest.fn((key: string, value: unknown) => {
      state.set(key, value);
    }),
    promise: jest.fn(() => promiseHandle),
  };

  return {
    ctx: ctx as unknown as restate.WorkflowContext,
    sleepCalls,
  };
}

describe('MaintenanceWindowWorkflow', () => {
  it('activates immediately when workflow starts past startsAtUtc', async () => {
    const activate = jest.fn((windowId: string) => {
      void windowId;
      return Promise.resolve(undefined);
    });
    const completeFromTimer = jest.fn((windowId: string) => {
      void windowId;
      return Promise.resolve(undefined);
    });
    const workflow = new MaintenanceWindowWorkflow({
      activate,
      completeFromTimer,
    } as unknown as MaintenanceWindowUseCases);

    const raceSpy = jest
      .spyOn(restate.RestatePromise, 'race')
      .mockResolvedValue({ type: 'TIMER' });

    try {
      const nowMs = Date.parse('2027-01-02T10:05:00.000Z');
      const { ctx, sleepCalls } = makeFakeContext(nowMs);

      const result = await workflow.run(ctx, {
        windowId: 'win-late-1',
        startsAtUtc: '2027-01-02T10:00:00.000Z',
        endsAtUtc: '2027-01-02T10:30:00.000Z',
      });

      expect(result).toEqual({ status: 'COMPLETED' });
      expect(activate).toHaveBeenCalledTimes(1);
      expect(activate).toHaveBeenCalledWith('win-late-1');
      expect(completeFromTimer).toHaveBeenCalledTimes(1);
      expect(sleepCalls).toEqual([{ milliseconds: 25 * 60_000 }]);
    } finally {
      raceSpy.mockRestore();
    }
  });

  it('sleeps until startsAtUtc before activating when started early', async () => {
    const activate = jest.fn((windowId: string) => {
      void windowId;
      return Promise.resolve(undefined);
    });
    const completeFromTimer = jest.fn((windowId: string) => {
      void windowId;
      return Promise.resolve(undefined);
    });
    const workflow = new MaintenanceWindowWorkflow({
      activate,
      completeFromTimer,
    } as unknown as MaintenanceWindowUseCases);

    const raceSpy = jest
      .spyOn(restate.RestatePromise, 'race')
      .mockResolvedValue({ type: 'TIMER' });

    try {
      const nowMs = Date.parse('2027-01-02T09:55:00.000Z');
      const { ctx, sleepCalls } = makeFakeContext(nowMs);

      await workflow.run(ctx, {
        windowId: 'win-early-1',
        startsAtUtc: '2027-01-02T10:00:00.000Z',
        endsAtUtc: '2027-01-02T10:30:00.000Z',
      });

      expect(sleepCalls[0]).toEqual({ milliseconds: 5 * 60_000 });
      expect(activate).toHaveBeenCalledTimes(1);
      expect(activate).toHaveBeenCalledWith('win-early-1');
      expect(completeFromTimer).toHaveBeenCalledTimes(1);
    } finally {
      raceSpy.mockRestore();
    }
  });
});

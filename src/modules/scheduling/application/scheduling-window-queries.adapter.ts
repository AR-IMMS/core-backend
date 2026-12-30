import { Inject, Injectable } from '@nestjs/common';
import type {
  SchedulingEvaluateSuppressionInputV1,
  SchedulingEvaluateSuppressionResultV1,
  SchedulingWindowQueriesPort,
} from '../contracts';
import type { SchedulingStorePort } from './scheduling-store.port';
import { SCHEDULING_STORE } from './scheduling.tokens';

@Injectable()
export class SchedulingWindowQueriesAdapter implements SchedulingWindowQueriesPort {
  constructor(
    @Inject(SCHEDULING_STORE)
    private readonly store: SchedulingStorePort,
  ) {}

  async evaluateSuppression(
    input: SchedulingEvaluateSuppressionInputV1,
  ): Promise<SchedulingEvaluateSuppressionResultV1> {
    const activeWindows = await this.store.findActiveWindowsCoveringTarget({
      assetRef: input.assetRef,
      siteId: input.siteId,
      roomId: input.roomId,
      rackId: input.rackId,
      evaluatedAtUtc: input.evaluatedAtUtc,
    });

    if (activeWindows.length === 0) {
      return { decision: 'ALLOW', windowId: null };
    }

    return {
      decision: 'SUPPRESSED',
      windowId: activeWindows[0].windowId,
    };
  }
}

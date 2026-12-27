import { Injectable } from '@nestjs/common';
import * as restate from '@restatedev/restate-sdk';
import {
  RestateHandler,
  type RestateDefinitionProvider,
} from '@platform/orchestration';
import { PmScheduleUseCases } from '../../application/pm-schedule.use-cases';
import { SCHEDULING_PM_WORKFLOW_NAME } from './scheduling-submission-auth';

export interface PmScheduleWorkflowInput {
  readonly scheduleId: string;
  readonly nextWakeupAtUtc: string;
}

export interface PmScheduleSignalPayload {
  readonly signal: 'recompute' | 'pause' | 'archive';
}

export type PmScheduleWorkflowContract = {
  run(
    ctx: restate.WorkflowContext,
    input: PmScheduleWorkflowInput,
  ): Promise<{ readonly status: 'STOPPED' }>;
  controlSignal(
    ctx: restate.WorkflowSharedContext,
    payload: PmScheduleSignalPayload,
  ): Promise<void>;
};

const CONTROL_VERSION_KEY = 'control_version';

@RestateHandler()
@Injectable()
export class PmScheduleWorkflow implements RestateDefinitionProvider {
  constructor(private readonly schedules: PmScheduleUseCases) {}

  getDefinition() {
    return restate.workflow({
      name: SCHEDULING_PM_WORKFLOW_NAME,
      options: { ingressPrivate: true },
      handlers: {
        run: (ctx: restate.WorkflowContext, input: PmScheduleWorkflowInput) =>
          this.run(ctx, input),
        controlSignal: (
          ctx: restate.WorkflowSharedContext,
          payload: PmScheduleSignalPayload,
        ) => this.controlSignal(ctx, payload),
      },
    });
  }

  async run(
    ctx: restate.WorkflowContext,
    input: PmScheduleWorkflowInput,
  ): Promise<{ readonly status: 'STOPPED' }> {
    let nextWakeupIso: string | null = input.nextWakeupAtUtc;

    while (nextWakeupIso) {
      const controlVersion = (await ctx.get<number>(CONTROL_VERSION_KEY)) ?? 0;
      const promiseKey = `pm_control_${controlVersion}`;
      const nowMs = await ctx.date.now();
      const targetMs = new Date(nextWakeupIso).getTime();
      const delayMs = Math.max(0, targetMs - nowMs);

      const winner = await restate.RestatePromise.race([
        ctx
          .promise<PmScheduleSignalPayload>(promiseKey)
          .get()
          .map((sig) => ({ type: 'SIGNAL' as const, sig })),
        ctx
          .sleep({ milliseconds: delayMs })
          .map(() => ({ type: 'TIMER' as const })),
      ]);

      if (winner.type === 'SIGNAL' && winner.sig) {
        ctx.set(CONTROL_VERSION_KEY, controlVersion + 1);
        if (winner.sig.signal === 'pause' || winner.sig.signal === 'archive') {
          return { status: 'STOPPED' };
        }
        nextWakeupIso = await ctx.run('resolve-next-wakeup', () =>
          this.schedules.getNextWakeupAtUtc(input.scheduleId),
        );
        continue;
      }

      const result = await ctx.run('materialize-occurrence', () =>
        this.schedules.materializeNextOccurrence(input.scheduleId),
      );
      nextWakeupIso = result.nextWakeupAtUtc;
    }

    return { status: 'STOPPED' };
  }

  async controlSignal(
    ctx: restate.WorkflowSharedContext,
    payload: PmScheduleSignalPayload,
  ): Promise<void> {
    const controlVersion = (await ctx.get<number>(CONTROL_VERSION_KEY)) ?? 0;
    await ctx
      .promise<PmScheduleSignalPayload>(`pm_control_${controlVersion}`)
      .resolve(payload);
  }
}

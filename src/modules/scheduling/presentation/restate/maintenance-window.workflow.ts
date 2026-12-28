import { Injectable } from '@nestjs/common';
import * as restate from '@restatedev/restate-sdk';
import {
  RestateHandler,
  type RestateDefinitionProvider,
} from '@platform/orchestration';
import { MaintenanceWindowUseCases } from '../../application/maintenance-window.use-cases';
import { SCHEDULING_WINDOW_WORKFLOW_NAME } from './scheduling-submission-auth';

export interface MaintenanceWindowWorkflowInput {
  readonly windowId: string;
  readonly startsAtUtc: string;
  readonly endsAtUtc: string;
}

export interface MaintenanceWindowSignalPayload {
  readonly signal: 'extend' | 'end_early' | 'cancel';
  readonly newEndsAtUtc?: string;
}

export type MaintenanceWindowWorkflowContract = {
  run(
    ctx: restate.WorkflowContext,
    input: MaintenanceWindowWorkflowInput,
  ): Promise<{ readonly status: 'COMPLETED' | 'CANCELLED' }>;
  controlSignal(
    ctx: restate.WorkflowSharedContext,
    payload: MaintenanceWindowSignalPayload,
  ): Promise<void>;
};

const CONTROL_VERSION_KEY = 'control_version';

@RestateHandler()
@Injectable()
export class MaintenanceWindowWorkflow implements RestateDefinitionProvider {
  constructor(private readonly windows: MaintenanceWindowUseCases) {}

  getDefinition() {
    return restate.workflow({
      name: SCHEDULING_WINDOW_WORKFLOW_NAME,
      options: { ingressPrivate: true },
      handlers: {
        run: (
          ctx: restate.WorkflowContext,
          input: MaintenanceWindowWorkflowInput,
        ) => this.run(ctx, input),
        controlSignal: (
          ctx: restate.WorkflowSharedContext,
          payload: MaintenanceWindowSignalPayload,
        ) => this.controlSignal(ctx, payload),
      },
    });
  }

  async run(
    ctx: restate.WorkflowContext,
    input: MaintenanceWindowWorkflowInput,
  ): Promise<{ readonly status: 'COMPLETED' | 'CANCELLED' }> {
    const startMs = new Date(input.startsAtUtc).getTime();
    const initialNow = await ctx.date.now();
    if (startMs > initialNow) {
      await ctx.sleep({ milliseconds: startMs - initialNow });
      await ctx.run('activate-window', () =>
        this.windows.activate(input.windowId),
      );
    }

    let targetEndMs = new Date(input.endsAtUtc).getTime();

    while (true) {
      const controlVersion = (await ctx.get<number>(CONTROL_VERSION_KEY)) ?? 0;
      const promiseKey = `window_control_${controlVersion}`;
      const nowMs = await ctx.date.now();
      const remainingMs = Math.max(0, targetEndMs - nowMs);
      const winner = await restate.RestatePromise.race([
        ctx
          .promise<MaintenanceWindowSignalPayload>(promiseKey)
          .get()
          .map((sig) => ({ type: 'SIGNAL' as const, sig })),
        ctx
          .sleep({ milliseconds: remainingMs })
          .map(() => ({ type: 'TIMER' as const })),
      ]);

      if (winner.type === 'TIMER') {
        await ctx.run('complete-window-timer', () =>
          this.windows.completeFromTimer(input.windowId),
        );
        return { status: 'COMPLETED' };
      }

      if (winner.type === 'SIGNAL' && winner.sig) {
        ctx.set(CONTROL_VERSION_KEY, controlVersion + 1);
        if (winner.sig.signal === 'cancel') {
          return { status: 'CANCELLED' };
        }
        if (winner.sig.signal === 'end_early') {
          return { status: 'COMPLETED' };
        }
        if (winner.sig.signal === 'extend' && winner.sig.newEndsAtUtc) {
          targetEndMs = new Date(winner.sig.newEndsAtUtc).getTime();
        }
      }
    }
  }

  async controlSignal(
    ctx: restate.WorkflowSharedContext,
    payload: MaintenanceWindowSignalPayload,
  ): Promise<void> {
    const controlVersion = (await ctx.get<number>(CONTROL_VERSION_KEY)) ?? 0;
    await ctx
      .promise<MaintenanceWindowSignalPayload>(
        `window_control_${controlVersion}`,
      )
      .resolve(payload);
  }
}

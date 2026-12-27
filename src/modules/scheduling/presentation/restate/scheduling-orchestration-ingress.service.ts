import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as restate from '@restatedev/restate-sdk';
import {
  RestateHandler,
  type RestateDefinitionProvider,
} from '@platform/orchestration';
import type { MaintenanceWindowWorkflowContract } from './maintenance-window.workflow';
import type { PmScheduleWorkflowContract } from './pm-schedule.workflow';
import type { ProactiveScanWorkflowContract } from './proactive-scheduling-scan.workflow';
import {
  SCHEDULING_ORCHESTRATION_INGRESS_NAME,
  SCHEDULING_PM_WORKFLOW_NAME,
  SCHEDULING_SCAN_WORKFLOW_NAME,
  SCHEDULING_WINDOW_WORKFLOW_NAME,
  verifySchedulingSubmission,
  type SchedulingSubmissionMessage,
} from './scheduling-submission-auth';

/** Public HMAC-authenticated Restate ingress for Scheduling durable workflows. */
@RestateHandler()
@Injectable()
export class SchedulingOrchestrationIngressService implements RestateDefinitionProvider {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  getDefinition() {
    return restate.service({
      name: SCHEDULING_ORCHESTRATION_INGRESS_NAME,
      handlers: {
        submitWindow: (ctx: restate.Context, input: unknown) =>
          this.submitWindow(ctx, input),
        signalWindow: (ctx: restate.Context, input: unknown) =>
          this.signalWindow(ctx, input),
        submitPmSchedule: (ctx: restate.Context, input: unknown) =>
          this.submitPmSchedule(ctx, input),
        signalPmSchedule: (ctx: restate.Context, input: unknown) =>
          this.signalPmSchedule(ctx, input),
        submitProactiveScan: (ctx: restate.Context, input: unknown) =>
          this.submitProactiveScan(ctx, input),
      },
    });
  }

  async submitWindow(ctx: restate.Context, input: unknown): Promise<void> {
    const msg = await this.authenticate(ctx, input, 'submitWindow');
    ctx
      .workflowSendClient<MaintenanceWindowWorkflowContract>(
        { name: SCHEDULING_WINDOW_WORKFLOW_NAME },
        msg.window_id,
      )
      .run({
        windowId: msg.window_id,
        startsAtUtc: msg.starts_at_utc,
        endsAtUtc: msg.ends_at_utc,
      });
  }

  async signalWindow(ctx: restate.Context, input: unknown): Promise<void> {
    const msg = await this.authenticate(ctx, input, 'signalWindow');
    await ctx
      .workflowClient<MaintenanceWindowWorkflowContract>(
        { name: SCHEDULING_WINDOW_WORKFLOW_NAME },
        msg.window_id,
      )
      .controlSignal({
        signal: msg.signal,
        newEndsAtUtc: msg.new_ends_at_utc,
      });
  }

  async submitPmSchedule(ctx: restate.Context, input: unknown): Promise<void> {
    const msg = await this.authenticate(ctx, input, 'submitPmSchedule');
    ctx
      .workflowSendClient<PmScheduleWorkflowContract>(
        { name: SCHEDULING_PM_WORKFLOW_NAME },
        msg.schedule_id,
      )
      .run({
        scheduleId: msg.schedule_id,
        nextWakeupAtUtc: msg.next_wakeup_at_utc,
      });
  }

  async signalPmSchedule(ctx: restate.Context, input: unknown): Promise<void> {
    const msg = await this.authenticate(ctx, input, 'signalPmSchedule');
    await ctx
      .workflowClient<PmScheduleWorkflowContract>(
        { name: SCHEDULING_PM_WORKFLOW_NAME },
        msg.schedule_id,
      )
      .controlSignal({ signal: msg.signal });
  }

  async submitProactiveScan(
    ctx: restate.Context,
    input: unknown,
  ): Promise<void> {
    const msg = await this.authenticate(ctx, input, 'submitProactiveScan');
    ctx
      .workflowSendClient<ProactiveScanWorkflowContract>(
        { name: SCHEDULING_SCAN_WORKFLOW_NAME },
        msg.scan_id,
      )
      .run({
        scanId: msg.scan_id,
        lookbackDays: msg.lookback_days,
        horizonDays: msg.horizon_days,
      });
  }

  private async authenticate<
    TAction extends SchedulingSubmissionMessage['action'],
  >(
    ctx: restate.Context,
    input: unknown,
    action: TAction,
  ): Promise<
    Extract<SchedulingSubmissionMessage, { readonly action: TAction }>
  > {
    const verified = await ctx.run(`authenticate-scheduling-${action}`, () => {
      const key =
        this.config.get<string>('SCHEDULING_RESTATE_SUBMISSION_KEY') ??
        this.config.get<string>('INCIDENT_INVESTIGATION_SUBMISSION_KEY');
      return verifySchedulingSubmission(input, key, action, Date.now());
    });
    if (!verified) {
      throw new restate.TerminalError('INVALID_SCHEDULING_CALLER', {
        errorCode: 403,
      });
    }
    return verified;
  }
}

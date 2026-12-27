import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RestateClient } from '@platform/orchestration';
import type { SchedulingWorkflowSignalPort } from '../../application/scheduling-workflow-signal.port';
import {
  SCHEDULING_ORCHESTRATION_INGRESS_NAME,
  signSchedulingSubmission,
  type SchedulingIngressContract,
  type SchedulingSubmissionMessage,
} from '../../presentation/restate/scheduling-submission-auth';

@Injectable()
export class RestateSchedulingSignalAdapter implements SchedulingWorkflowSignalPort {
  private readonly logger = new Logger(RestateSchedulingSignalAdapter.name);

  constructor(
    @Inject(ConfigService) private readonly config: ConfigService,
    @Optional() private readonly restate?: RestateClient,
  ) {}

  async submitWindow(input: {
    readonly windowId: string;
    readonly startsAtUtc: string;
    readonly endsAtUtc: string;
  }): Promise<void> {
    await this.send({
      action: 'submitWindow',
      window_id: input.windowId,
      starts_at_utc: input.startsAtUtc,
      ends_at_utc: input.endsAtUtc,
      issued_at: Date.now(),
    });
  }

  async signalWindow(input: {
    readonly windowId: string;
    readonly signal: 'extend' | 'end_early' | 'cancel';
    readonly newEndsAtUtc?: string;
  }): Promise<void> {
    await this.send({
      action: 'signalWindow',
      window_id: input.windowId,
      signal: input.signal,
      new_ends_at_utc: input.newEndsAtUtc,
      issued_at: Date.now(),
    });
  }

  async submitPmSchedule(input: {
    readonly scheduleId: string;
    readonly nextWakeupAtUtc: string;
  }): Promise<void> {
    await this.send({
      action: 'submitPmSchedule',
      schedule_id: input.scheduleId,
      next_wakeup_at_utc: input.nextWakeupAtUtc,
      issued_at: Date.now(),
    });
  }

  async signalPmSchedule(input: {
    readonly scheduleId: string;
    readonly signal: 'recompute' | 'pause' | 'archive';
  }): Promise<void> {
    await this.send({
      action: 'signalPmSchedule',
      schedule_id: input.scheduleId,
      signal: input.signal,
      issued_at: Date.now(),
    });
  }

  async submitProactiveScan(input: {
    readonly scanId: string;
    readonly lookbackDays: number;
    readonly horizonDays: number;
  }): Promise<void> {
    await this.send({
      action: 'submitProactiveScan',
      scan_id: input.scanId,
      lookback_days: input.lookbackDays,
      horizon_days: input.horizonDays,
      issued_at: Date.now(),
    });
  }

  private async send(message: SchedulingSubmissionMessage): Promise<void> {
    if (!this.restate) {
      this.logger.warn(
        `RestateClient unavailable; skipping ${message.action} signal`,
      );
      return;
    }

    const key =
      this.config.get<string>('SCHEDULING_RESTATE_SUBMISSION_KEY') ??
      this.config.get<string>('INCIDENT_INVESTIGATION_SUBMISSION_KEY');
    if (!key) {
      this.logger.warn(
        `SCHEDULING_RESTATE_SUBMISSION_KEY not configured; skipping ${message.action} signal`,
      );
      return;
    }

    const signed = signSchedulingSubmission(message, key);
    const client = this.restate
      .getIngress()
      .serviceClient<SchedulingIngressContract>({
        name: SCHEDULING_ORCHESTRATION_INGRESS_NAME,
      });

    switch (message.action) {
      case 'submitWindow':
        await client.submitWindow(signed);
        break;
      case 'signalWindow':
        await client.signalWindow(signed);
        break;
      case 'submitPmSchedule':
        await client.submitPmSchedule(signed);
        break;
      case 'signalPmSchedule':
        await client.signalPmSchedule(signed);
        break;
      case 'submitProactiveScan':
        await client.submitProactiveScan(signed);
        break;
    }
  }
}

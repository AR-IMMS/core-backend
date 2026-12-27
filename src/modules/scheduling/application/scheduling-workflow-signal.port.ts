export interface SchedulingWorkflowSignalPort {
  submitWindow(input: {
    readonly windowId: string;
    readonly startsAtUtc: string;
    readonly endsAtUtc: string;
  }): Promise<void>;
  signalWindow(input: {
    readonly windowId: string;
    readonly signal: 'extend' | 'end_early' | 'cancel';
    readonly newEndsAtUtc?: string;
  }): Promise<void>;
  submitPmSchedule(input: {
    readonly scheduleId: string;
    readonly nextWakeupAtUtc: string;
  }): Promise<void>;
  signalPmSchedule(input: {
    readonly scheduleId: string;
    readonly signal: 'recompute' | 'pause' | 'archive';
  }): Promise<void>;
  submitProactiveScan(input: {
    readonly scanId: string;
    readonly lookbackDays: number;
    readonly horizonDays: number;
  }): Promise<void>;
}

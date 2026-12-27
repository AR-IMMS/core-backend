import { createHmac, timingSafeEqual } from 'node:crypto';
import type * as restate from '@restatedev/restate-sdk';
import { z } from 'zod';

export const SCHEDULING_ORCHESTRATION_INGRESS_NAME =
  'SchedulingOrchestrationIngress';
export const SCHEDULING_WINDOW_WORKFLOW_NAME = 'MaintenanceWindowWorkflow';
export const SCHEDULING_PM_WORKFLOW_NAME = 'PmScheduleWorkflow';
export const SCHEDULING_SCAN_WORKFLOW_NAME = 'ProactiveSchedulingScanWorkflow';

export type SchedulingIngressContract = {
  submitWindow(ctx: restate.Context, input: unknown): Promise<void>;
  signalWindow(ctx: restate.Context, input: unknown): Promise<void>;
  submitPmSchedule(ctx: restate.Context, input: unknown): Promise<void>;
  signalPmSchedule(ctx: restate.Context, input: unknown): Promise<void>;
  submitProactiveScan(ctx: restate.Context, input: unknown): Promise<void>;
};

const boundedId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._:-]{1,128}$/);

const schedulingSubmissionSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('submitWindow'),
      window_id: boundedId,
      starts_at_utc: z.string(),
      ends_at_utc: z.string(),
      issued_at: z.number().int(),
    })
    .strict(),
  z
    .object({
      action: z.literal('signalWindow'),
      window_id: boundedId,
      signal: z.enum(['extend', 'end_early', 'cancel']),
      new_ends_at_utc: z.string().optional(),
      issued_at: z.number().int(),
    })
    .strict(),
  z
    .object({
      action: z.literal('submitPmSchedule'),
      schedule_id: boundedId,
      next_wakeup_at_utc: z.string(),
      issued_at: z.number().int(),
    })
    .strict(),
  z
    .object({
      action: z.literal('signalPmSchedule'),
      schedule_id: boundedId,
      signal: z.enum(['recompute', 'pause', 'archive']),
      issued_at: z.number().int(),
    })
    .strict(),
  z
    .object({
      action: z.literal('submitProactiveScan'),
      scan_id: boundedId,
      lookback_days: z.number().int().min(1).max(90),
      horizon_days: z.number().int().min(1).max(30),
      issued_at: z.number().int(),
    })
    .strict(),
]);

export type SchedulingSubmissionMessage = z.infer<
  typeof schedulingSubmissionSchema
>;

export interface SignedSchedulingSubmission {
  readonly payload: string;
  readonly signature: string;
}

const MAX_CLOCK_SKEW_MS = 300_000;

function computeSignature(payload: string, key: string): Buffer {
  return createHmac('sha256', Buffer.from(key, 'utf8'))
    .update(`scheduling-orchestration-v1:${payload}`)
    .digest();
}

export function signSchedulingSubmission(
  message: SchedulingSubmissionMessage,
  key: string,
): SignedSchedulingSubmission {
  if (key.length < 32) {
    throw new Error(
      'SCHEDULING_RESTATE_SUBMISSION_KEY must be at least 32 characters',
    );
  }
  const payload = Buffer.from(JSON.stringify(message)).toString('base64url');
  return {
    payload,
    signature: computeSignature(payload, key).toString('hex'),
  };
}

export function verifySchedulingSubmission<
  TAction extends SchedulingSubmissionMessage['action'],
>(
  value: unknown,
  key: string | undefined,
  expectedAction: TAction,
  nowMs: number = Date.now(),
): Extract<SchedulingSubmissionMessage, { readonly action: TAction }> | null {
  if (!key || key.length < 32) {
    return null;
  }

  const envelope = z
    .object({
      payload: z
        .string()
        .min(1)
        .max(8192)
        .regex(/^[A-Za-z0-9_-]+$/),
      signature: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict()
    .safeParse(value);
  if (!envelope.success) {
    return null;
  }

  const expectedSig = computeSignature(envelope.data.payload, key);
  const actualSig = Buffer.from(envelope.data.signature, 'hex');
  if (
    expectedSig.length !== actualSig.length ||
    !timingSafeEqual(expectedSig, actualSig)
  ) {
    return null;
  }

  try {
    const raw = JSON.parse(
      Buffer.from(envelope.data.payload, 'base64url').toString('utf8'),
    ) as unknown;
    const parsed = schedulingSubmissionSchema.safeParse(raw);
    if (!parsed.success || parsed.data.action !== expectedAction) {
      return null;
    }
    if (Math.abs(nowMs - parsed.data.issued_at) > MAX_CLOCK_SKEW_MS) {
      return null;
    }
    return parsed.data as Extract<
      SchedulingSubmissionMessage,
      { readonly action: TAction }
    >;
  } catch {
    return null;
  }
}

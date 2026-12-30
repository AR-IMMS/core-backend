import { createHmac, timingSafeEqual } from 'node:crypto';
import type * as restate from '@restatedev/restate-sdk';
import { z } from 'zod';

export const INCIDENT_INVESTIGATION_INGRESS_NAME =
  'IncidentInvestigationIngress';
export const INCIDENT_INVESTIGATION_WORKFLOW_NAME =
  'IncidentInvestigationWorkflow';

export type InvestigationIngressContract = {
  submit(ctx: restate.Context, input: unknown): Promise<void>;
  signalReport(ctx: restate.Context, input: unknown): Promise<void>;
  signalFailure(ctx: restate.Context, input: unknown): Promise<void>;
};

const boundedId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._:-]{1,128}$/);

const investigationSubmissionSchema = z
  .object({
    action: z.enum(['submit', 'signalReport', 'signalFailure']),
    investigation_id: boundedId,
    incident_id: boundedId,
    failure_code: z.string().trim().min(1).max(128).optional(),
    issued_at: z.number().int(),
  })
  .strict();

export type InvestigationSubmissionMessage = z.infer<
  typeof investigationSubmissionSchema
>;

export interface SignedInvestigationSubmission {
  readonly payload: string;
  readonly signature: string;
}

const MAX_CLOCK_SKEW_MS = 300_000;

function computeSignature(payload: string, key: string): Buffer {
  return createHmac('sha256', Buffer.from(key, 'utf8'))
    .update(`incident-investigation-v1:${payload}`)
    .digest();
}

export function signInvestigationSubmission(
  message: InvestigationSubmissionMessage,
  key: string,
): SignedInvestigationSubmission {
  if (key.length < 32) {
    throw new Error(
      'INCIDENT_INVESTIGATION_SUBMISSION_KEY must be at least 32 characters',
    );
  }
  const payload = Buffer.from(JSON.stringify(message)).toString('base64url');
  return {
    payload,
    signature: computeSignature(payload, key).toString('hex'),
  };
}

export function verifyInvestigationSubmission(
  value: unknown,
  key: string | undefined,
  expectedAction: InvestigationSubmissionMessage['action'],
  nowMs: number = Date.now(),
): InvestigationSubmissionMessage | null {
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
    const parsed = investigationSubmissionSchema.safeParse(raw);
    if (!parsed.success) {
      return null;
    }
    if (parsed.data.action !== expectedAction) {
      return null;
    }
    if (Math.abs(nowMs - parsed.data.issued_at) > MAX_CLOCK_SKEW_MS) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

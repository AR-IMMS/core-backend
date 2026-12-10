import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const bounded = z.string().min(1).max(512);
const operationId = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);

const cascadeSubmissionSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('submit'),
      operationId,
      issuedAt: z.number().int(),
      nodeId: bounded,
      lifecycleAction: z.enum(['UNMAP', 'RETIRE', 'PURGE']),
      target: z
        .object({
          bindingId: bounded,
          invitationId: bounded,
          installationId: bounded,
          fleetBindingId: bounded,
        })
        .strict(),
      actor: z.object({ actorId: bounded, requestId: bounded }).strict(),
    })
    .strict(),
  z
    .object({
      action: z.literal('status'),
      operationId,
      issuedAt: z.number().int(),
    })
    .strict(),
]);

export type CascadeSubmissionMessage = z.infer<typeof cascadeSubmissionSchema>;
export interface SignedCascadeSubmission {
  payload: string;
  signature: string;
}

function computeSignature(payload: string, key: string): Buffer {
  return createHmac('sha256', Buffer.from(key, 'hex'))
    .update(`asset-lifecycle-cascade-v1:${payload}`)
    .digest();
}

export function signCascadeSubmission(
  message: CascadeSubmissionMessage,
  key: string,
): SignedCascadeSubmission {
  const payload = Buffer.from(JSON.stringify(message)).toString('base64url');
  return {
    payload,
    signature: computeSignature(payload, key).toString('hex'),
  };
}

export function verifyCascadeSubmission(
  value: unknown,
  key: string | undefined,
  operation: string,
  action: CascadeSubmissionMessage['action'],
  now: number,
): CascadeSubmissionMessage | null {
  if (!key || !/^[0-9a-fA-F]{64}$/.test(key)) return null;
  const parsed = z
    .object({
      payload: z
        .string()
        .min(1)
        .max(16384)
        .regex(/^[A-Za-z0-9_-]+$/),
      signature: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict()
    .safeParse(value);
  if (
    !parsed.success ||
    !timingSafeEqual(
      computeSignature(parsed.data.payload, key),
      Buffer.from(parsed.data.signature, 'hex'),
    )
  ) {
    return null;
  }
  try {
    const message = cascadeSubmissionSchema.safeParse(
      JSON.parse(
        Buffer.from(parsed.data.payload, 'base64url').toString('utf8'),
      ),
    );
    if (
      !message.success ||
      message.data.operationId !== operation ||
      message.data.action !== action ||
      Math.abs(now - message.data.issuedAt) > 300_000
    ) {
      return null;
    }
    return message.data;
  } catch {
    return null;
  }
}

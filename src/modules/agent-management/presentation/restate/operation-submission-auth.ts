import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
const id = z.string().min(1).max(512);
const operationId = z.string().regex(/^[a-f0-9]{64}$/);
const schema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('submit'),
      operationId,
      issuedAt: z.number().int(),
      bindingId: id,
      nodeId: id,
      actor: z.object({ actorId: id, requestId: id }).strict(),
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
export type SubmissionMessage = z.infer<typeof schema>;
export interface SignedSubmission {
  payload: string;
  signature: string;
}
function signature(payload: string, key: string) {
  return createHmac('sha256', Buffer.from(key, 'hex'))
    .update(`fleet-operation-v1:${payload}`)
    .digest();
}
/** Sign a bounded internal request; no secret is passed into Restate. */
export function signSubmission(
  message: SubmissionMessage,
  key: string,
): SignedSubmission {
  const payload = Buffer.from(JSON.stringify(message)).toString('base64url');
  return { payload, signature: signature(payload, key).toString('hex') };
}
/** Authenticate the action, key and timestamp before using native workflow APIs. */
export function verifySubmission(
  value: unknown,
  key: string | undefined,
  operation: string,
  action: SubmissionMessage['action'],
  now: number,
): SubmissionMessage | null {
  if (!key || !/^[0-9a-fA-F]{64}$/.test(key)) return null;
  const parsed = z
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
  if (
    !parsed.success ||
    !timingSafeEqual(
      signature(parsed.data.payload, key),
      Buffer.from(parsed.data.signature, 'hex'),
    )
  )
    return null;
  try {
    const message = schema.safeParse(
      JSON.parse(
        Buffer.from(parsed.data.payload, 'base64url').toString('utf8'),
      ),
    );
    if (
      !message.success ||
      message.data.operationId !== operation ||
      message.data.action !== action ||
      Math.abs(now - message.data.issuedAt) > 300_000
    )
      return null;
    return message.data;
  } catch {
    return null;
  }
}

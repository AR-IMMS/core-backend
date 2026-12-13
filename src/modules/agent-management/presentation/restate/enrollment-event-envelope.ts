import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { EnrollmentCompletedEvent } from '../../application/enrollment/enrollment-completed.event';

const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);
const canonicalUuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const uuidV4 = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
const schema = z
  .object({
    event_id: z.string().min(1).max(160),
    event_type: z.literal('fleet.enrollment.completed'),
    schema_version: z.literal(2),
    occurred_at: z.iso.datetime({ offset: true }),
    data: z
      .object({
        operation_id: id.optional(),
        invitation_id: id,
        installation_id: canonicalUuid,
        node_id: id,
        fleet_binding_id: uuidV4,
      })
      .strict(),
  })
  .strict();
const envelope = z
  .object({
    payload: z
      .string()
      .min(1)
      .max(8192)
      .regex(/^[A-Za-z0-9_-]+$/),
    signature: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

/** Authenticate the raw encoded payload before parsing or consulting storage. */
export function decodeEnrollmentEvent(
  input: unknown,
  key?: string,
): EnrollmentCompletedEvent | null {
  if (!key || !/^[0-9a-fA-F]{64}$/.test(key)) return null;
  const parsed = envelope.safeParse(input);
  if (!parsed.success) return null;
  const { payload, signature } = parsed.data;
  const expected = createHmac('sha256', Buffer.from(key, 'hex'))
    .update(`fleet-enrollment-v1:${payload}`)
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return null;
  try {
    const event = schema.safeParse(
      JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')),
    );
    if (
      !event.success ||
      event.data.event_id !== `enrollment:${event.data.data.invitation_id}`
    )
      return null;
    return event.data;
  } catch {
    return null;
  }
}

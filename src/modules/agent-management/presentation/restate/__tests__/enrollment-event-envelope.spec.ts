import { createHmac } from 'node:crypto';
import { decodeEnrollmentEvent } from '../enrollment-event-envelope';
import { signSubmission, verifySubmission } from '../operation-submission-auth';

const agentId = '11111111-1111-4111-8111-111111111111';
const enrollmentId = '22222222-2222-4222-8222-222222222222';
const key = 'ab'.repeat(32);
const event = {
  event_id: 'enrollment:invite-1',
  event_type: 'fleet.enrollment.completed',
  schema_version: 2,
  occurred_at: '2026-12-01T00:00:00Z',
  data: {
    operation_id: 'op-1',
    invitation_id: 'invite-1',
    installation_id: agentId,
    node_id: 'node-1',
    fleet_binding_id: enrollmentId,
  },
};
function signed(value: unknown) {
  const payload = Buffer.from(JSON.stringify(value)).toString('base64url');
  return {
    payload,
    signature: createHmac('sha256', Buffer.from(key, 'hex'))
      .update(`fleet-enrollment-v1:${payload}`)
      .digest('hex'),
  };
}
describe('Authenticated enrollment event envelope', () => {
  test('accepts the exact signed v2 event', () =>
    expect(decodeEnrollmentEvent(signed(event), key)).toEqual(event));
  test('rejects missing, wrong or forged credentials', () => {
    expect(decodeEnrollmentEvent(signed(event))).toBeNull();
    expect(decodeEnrollmentEvent(signed(event), '00'.repeat(32))).toBeNull();
    expect(
      decodeEnrollmentEvent({ ...signed(event), payload: 'e30' }, key),
    ).toBeNull();
  });
  test('rejects signed invalid identity, v1 schema, non-UUIDv4 binding and secret fields', () => {
    for (const value of [
      { ...event, event_id: 'other' },
      { ...event, schema_version: 1 },
      { ...event, data: { ...event.data, installation_id: 'agent-1' } },
      { ...event, data: { ...event.data, fleet_binding_id: 'credential-1' } },
      { ...event, data: { ...event.data, credential: 'secret' } },
      { ...event, occurred_at: 'invalid' },
    ])
      expect(decodeEnrollmentEvent(signed(value), key)).toBeNull();
  });
});
describe('Authenticated operation submission', () => {
  const id = 'a'.repeat(64);
  const now = 1_800_000_000_000;
  const message = { action: 'status' as const, operationId: id, issuedAt: now };
  test('validates action, target and bounded replay window', () => {
    const value = signSubmission(message, key);
    expect(verifySubmission(value, key, id, 'status', now)).toEqual(message);
    expect(verifySubmission(value, key, id, 'submit', now)).toBeNull();
    expect(
      verifySubmission(value, key, 'b'.repeat(64), 'status', now),
    ).toBeNull();
    expect(
      verifySubmission(value, key, id, 'status', now + 300_001),
    ).toBeNull();
    expect(
      verifySubmission(value, '00'.repeat(32), id, 'status', now),
    ).toBeNull();
  });
});

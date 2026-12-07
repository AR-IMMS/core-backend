import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { isRecord } from '../contracts/fleet-lifecycle.contract';
import { withFleetDatabase } from './durability.assertions';
import { CORE_API, requestJson } from './invocation.client';
import { createEmptyNode } from './lifecycle.fixture';
import { tlsPost } from './tls.client';

export interface Invitation {
  id: string;
  token: string;
}
export interface Enrollment {
  nodeId: string;
  agentId: string;
  enrollmentId: string;
  invitationId: string;
  attemptId: string;
  proof: string;
  opampId: string;
  otlpId: string;
  opampToken: string;
  otlpToken: string;
}
export interface EnrolledFixture {
  enrollment: Enrollment;
  pending: Invitation;
}

/** Read Core response envelopes without logging potentially sensitive fields. */
function data(value: unknown): Record<string, unknown> {
  assert(isRecord(value) && isRecord(value.data), 'Invalid Core response');
  return value.data;
}
function text(value: unknown): string {
  assert(
    typeof value === 'string' && value.length > 0,
    'Expected nonempty field',
  );
  return value;
}

/** Create a separate topology per fixture using authenticated real Core APIs. */
export async function createPlacedNode(token: string): Promise<string> {
  const id = randomUUID();
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  const topology = `${CORE_API}/asset-topology`;
  const post = async (
    path: string,
    body: unknown,
    extra: Record<string, string> = {},
  ) =>
    data(
      await requestJson(`${topology}/${path}`, 201, {
        method: 'POST',
        headers: { ...headers, ...extra },
        body: JSON.stringify(body),
      }),
    );
  console.log('Fixture: creating Site/Room/Rack/Node through Core');
  const dc = data(
    await requestJson(`${topology}/data-centers/default`, 200, { headers }),
  );
  const site = await post(`data-centers/${text(dc.id)}/sites`, {
    name: `fm11-${id}`,
  });
  const room = await post(`sites/${text(site.id)}/rooms`, {
    name: `fm11-${id}`,
    width_mm: 4000,
    depth_mm: 4000,
    grid_snap_mm: 1000,
  });
  const map = data(
    await requestJson(`${topology}/rooms/${text(room.id)}/map`, 200, {
      headers,
    }),
  );
  assert(
    typeof map.layout_revision === 'number' &&
      Number.isSafeInteger(map.layout_revision),
  );
  const rack = await post(
    `rooms/${text(room.id)}/racks`,
    {
      name: `fm11-${id}`,
      column: 0,
      row: 0,
      rotation: 0,
      u_capacity: 42,
    },
    { 'If-Match': `"${map.layout_revision}"` },
  );
  const nodeId = await createEmptyNode(token, id);
  await post(`assets/${nodeId}/placement`, {
    rack_id: text(rack.id),
    u_position: 1,
  });
  console.log(`Fixture node=${nodeId}`);
  return nodeId;
}

/** Use the real Core invitation endpoint; never forge a Mongo credential. */
export async function invite(
  token: string,
  nodeId: string,
  targetAgentId?: string,
): Promise<Invitation> {
  const payload =
    targetAgentId === undefined
      ? { node_id: nodeId }
      : { node_id: nodeId, target_agent_id: targetAgentId };
  const value = data(
    await requestJson(`${CORE_API}/fleet/invitations`, 201, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': randomUUID(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    }),
  );
  assert(value.node_id === nodeId && value.status === 'PENDING');
  return { id: text(value.invitation_id), token: text(value.invitation_token) };
}

/** Act as an enrollment protocol client, not a simulated Fleet server. */
export async function enroll(
  nodeId: string,
  invitation: Invitation,
  agentId: string = randomUUID(),
): Promise<Enrollment> {
  const attemptId = randomUUID();
  const proof = randomBytes(32).toString('base64url');
  const response = await tlsPost('fleet', '/v1/enrollment/exchanges', {
    enrollment_attempt_id: attemptId,
    agent_id: agentId,
    invitation_token: invitation.token,
    recovery_proof: proof,
  });
  assert.equal(response.status, 201, 'Fleet exchange status');
  const value = response.body;
  assert(isRecord(value) && isRecord(value.otlp_credential));
  assert(value.node_id === nodeId && value.agent_id === agentId);
  assert(
    value.credential_scope === 'opamp.connect' &&
      value.otlp_credential.credential_scope === 'otlp.write',
  );
  const enrollmentId = await withFleetDatabase(async (db) => {
    const record = await db
      .collection<{ _id: string }>('identity_enrollments')
      .findOne({ invitation_id: invitation.id }, { projection: { _id: 1 } });
    return text(record?._id);
  });
  return {
    nodeId,
    agentId,
    enrollmentId,
    invitationId: invitation.id,
    attemptId,
    proof,
    opampId: text(value.credential_id),
    otlpId: text(value.otlp_credential.credential_id),
    opampToken: text(value.credential),
    otlpToken: text(value.otlp_credential.credential),
  };
}

/** Create two invitations before exchange so unlink must cancel the unused one. */
export async function enrolledFixture(token: string): Promise<EnrolledFixture> {
  const nodeId = await createPlacedNode(token);
  console.log('Fixture: requesting two invitations');
  const primary = await invite(token, nodeId);
  const pending = await invite(token, nodeId);
  console.log('Fixture: exchanging primary invitation over TLS');
  const enrollment = await enroll(nodeId, primary);
  console.log(
    `Fixture installation=${enrollment.agentId} enrollment=${enrollment.enrollmentId} generation=${enrollment.opampId}`,
  );
  // Do not synchronize the Core business projection until Phase C supports unlink.
  return { enrollment, pending };
}

export async function assertExchangeRejected(
  invitation: Invitation,
  expected: number,
): Promise<void> {
  const response = await tlsPost('fleet', '/v1/enrollment/exchanges', {
    enrollment_attempt_id: randomUUID(),
    agent_id: randomUUID(),
    invitation_token: invitation.token,
    recovery_proof: randomBytes(32).toString('base64url'),
  });
  assert.equal(response.status, expected, 'Rejected exchange status');
}

export async function assertRecovery(
  enrollment: Enrollment,
  expected: number,
): Promise<void> {
  const result = await tlsPost('fleet', '/v1/enrollment/recoveries', {
    enrollment_attempt_id: enrollment.attemptId,
    agent_id: enrollment.agentId,
    recovery_proof: enrollment.proof,
  });
  assert.equal(result.status, expected, 'Recovery status');
  if (expected === 200) {
    const body = result.body;
    assert(isRecord(body) && isRecord(body.otlp_credential));
    assert(
      body.credential_id === enrollment.opampId &&
        body.otlp_credential.credential_id === enrollment.otlpId,
    );
    assert(
      body.credential === enrollment.opampToken &&
        body.otlp_credential.credential === enrollment.otlpToken,
      'Recovery credential mismatch',
    );
  }
}

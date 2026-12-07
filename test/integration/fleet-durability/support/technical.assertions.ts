import assert from 'node:assert/strict';
import type { Connection } from 'mongoose';
import type {
  CloseGateResponse,
  GateState,
} from '../contracts/fleet-lifecycle.contract';
import type { Enrollment, Invitation } from './enrollment.fixture';

export type FleetDB = NonNullable<Connection['db']>;
interface EnrollmentRecord {
  _id: string;
  agent_id: string;
  invitation_id: string;
  node_id?: string;
  status: string;
}
interface Credential {
  _id: string;
  agent_id: string;
  enrollment_id: string;
  scope: string;
  status: string;
}
interface Gate {
  _id: string;
  status: GateState;
  version: number;
  pending_operation_id?: string;
  bound_agent_ids: string[];
  touch?: number;
}
interface Operation {
  _id: string;
  node_id: string;
  kind: string;
  transition: {
    version: number;
    previous_state: GateState;
    active_installation_id?: string;
    active_binding_id?: string;
  };
  unlinked?: boolean;
  completion?: { target_state: GateState; resulting_version: number };
}
interface InvitationRecord {
  _id: string;
  invitation_id: string;
  status: string;
  enrollment_id?: string;
  credential_id?: string;
}
const credentialFields = {
  _id: 1,
  agent_id: 1,
  enrollment_id: 1,
  scope: 1,
  status: 1,
};

/** Read exact generation; no digests, bearer tokens or escrow ciphertext. */
export async function assertPair(
  db: FleetDB,
  e: Enrollment,
  status: 'ACTIVE' | 'REVOKED',
): Promise<void> {
  const enrollment = await db
    .collection<EnrollmentRecord>('identity_enrollments')
    .findOne({ _id: e.enrollmentId });
  assert(enrollment);
  assert.equal(enrollment.agent_id, e.agentId);
  assert.equal(enrollment.invitation_id, e.invitationId);
  assert.equal(enrollment.node_id, e.nodeId);
  assert.equal(enrollment.status, status);

  const pair = await db
    .collection<Credential>('identity_credentials')
    .find({ enrollment_id: e.enrollmentId }, { projection: credentialFields })
    .toArray();
  assert.equal(pair.length, 2);
  const opamp = pair.find((c) => c.scope === 'opamp.connect');
  const otlp = pair.find((c) => c.scope === 'otlp.write');
  assert(opamp && otlp);
  assert.equal(opamp._id, e.opampId);
  assert.equal(otlp._id, e.otlpId);
  for (const c of pair) {
    assert.equal(c.agent_id, e.agentId);
    assert.equal(c.status, status);
  }
}

/** Verify canonical outcome, exact ownership and generation after each step. */
export async function assertTechnicalState(
  db: FleetDB,
  snapshot: CloseGateResponse,
  e: Enrollment,
  unlinked: boolean,
  completed?: GateState,
): Promise<void> {
  await assertPair(db, e, unlinked ? 'REVOKED' : 'ACTIVE');
  const gate = await db
    .collection<Gate>('identity_enrollment_gates')
    .findOne({ _id: e.nodeId });
  assert(gate);
  assert.equal(gate.status, completed ?? 'CLOSED');
  assert.equal(gate.version, snapshot.version + (completed ? 1 : 0));
  assert.equal(
    gate.pending_operation_id,
    completed ? undefined : snapshot.operation_id,
  );
  assert.deepEqual(gate.bound_agent_ids, unlinked ? [] : [e.agentId]);
  const op = await db
    .collection<Operation>('identity_enrollment_gate_operations')
    .findOne({ _id: snapshot.operation_id });
  assert(op);
  assert.equal(op.node_id, e.nodeId);
  assert.equal(op.kind, 'TRANSITION');
  assert.equal(op.transition.version, snapshot.version);
  assert.equal(op.transition.previous_state, snapshot.previous_state);
  assert.equal(op.transition.active_installation_id, e.agentId);
  assert.equal(op.transition.active_binding_id, e.enrollmentId);
  assert.equal(op.unlinked === true, unlinked);
  assert.deepEqual(
    op.completion,
    completed
      ? { target_state: completed, resulting_version: snapshot.version + 1 }
      : undefined,
  );
  assert.equal(
    await db.collection('identity_enrollments').countDocuments({
      node_id: e.nodeId,
      status: 'ACTIVE',
    }),
    unlinked ? 0 : 1,
  );
  const primary = await db
    .collection<InvitationRecord>('identity_enrollment_invitations')
    .findOne(
      { invitation_id: e.invitationId },
      { projection: { status: 1, enrollment_id: 1, credential_id: 1 } },
    );
  assert(
    primary &&
      primary.status === 'REDEEMED' &&
      primary.enrollment_id === e.enrollmentId &&
      primary.credential_id === e.opampId,
  );
}

export async function assertInvitation(
  db: FleetDB,
  invitation: Invitation,
  status: 'PENDING' | 'CANCELLED',
): Promise<void> {
  const record = await db
    .collection<InvitationRecord>('identity_enrollment_invitations')
    .findOne({ invitation_id: invitation.id }, { projection: { status: 1 } });
  assert(record && record.status === status);
  assert.equal(
    await db
      .collection<{ _id: string }>('identity_enrollment_invitation_escrow')
      .countDocuments({ _id: invitation.id }),
    status === 'PENDING' ? 1 : 0,
  );
}

/** Compare non-secret persisted effects across rejected and historical calls. */
export async function nodeSnapshot(
  db: FleetDB,
  nodeId: string,
): Promise<unknown> {
  const invitations = await db
    .collection<InvitationRecord>('identity_enrollment_invitations')
    .find(
      { node_id: nodeId },
      {
        projection: {
          _id: 1,
          invitation_id: 1,
          status: 1,
          enrollment_id: 1,
          credential_id: 1,
          agent_id: 1,
        },
      },
    )
    .sort({ _id: 1 })
    .toArray();
  const enrollments = await db
    .collection<EnrollmentRecord>('identity_enrollments')
    .find({ node_id: nodeId })
    .sort({ _id: 1 })
    .toArray();
  const enrollmentIds = enrollments.map((e) => e._id);
  const invitationIds = invitations.map((i) => i.invitation_id);
  return {
    gate: await db
      .collection<Gate>('identity_enrollment_gates')
      .findOne({ _id: nodeId }),
    operations: await db
      .collection<Operation>('identity_enrollment_gate_operations')
      .find({ node_id: nodeId })
      .sort({ _id: 1 })
      .toArray(),
    enrollments,
    credentials: await db
      .collection<Credential>('identity_credentials')
      .find(
        { enrollment_id: { $in: enrollmentIds } },
        { projection: credentialFields },
      )
      .sort({ _id: 1 })
      .toArray(),
    invitations,
    escrowCount: await db
      .collection<{ _id: string }>('identity_enrollment_invitation_escrow')
      .countDocuments({ _id: { $in: invitationIds } }),
  };
}

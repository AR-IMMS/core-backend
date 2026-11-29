import assert from 'node:assert/strict';
import mongoose, { type Connection } from 'mongoose';
import type {
  CloseGateResponse,
  GateState,
} from '../contracts/fleet-lifecycle.contract';

const DATABASE_NAME = 'ar_imms_fleet_durability_test';
const DATABASE_URI = `mongodb://127.0.0.1:37017/${DATABASE_NAME}?directConnection=true`;
type FleetDatabase = NonNullable<Connection['db']>;

interface GateRecord {
  _id: string;
  status: GateState;
  version: number;
  pending_operation_id?: string;
  bound_agent_ids: string[];
}

interface OperationRecord {
  _id: string;
  node_id: string;
  kind: string;
  transition: {
    version: number;
    previous_state: GateState;
    active_installation_id?: string;
    active_binding_id?: string;
  };
  completion?: { target_state: GateState; resulting_version: number };
  unlinked?: boolean;
}

/** Open only the named disposable DB. Assertions never write to Fleet state. */
export async function withFleetDatabase<T>(
  work: (db: FleetDatabase) => Promise<T>,
): Promise<T> {
  const connection = mongoose.createConnection(DATABASE_URI, {
    serverSelectionTimeoutMS: 5_000,
    socketTimeoutMS: 10_000,
    autoIndex: false,
    autoCreate: false,
  });
  try {
    await connection.asPromise();
    const db = connection.db;
    assert(db && db.databaseName === DATABASE_NAME);
    return await work(db);
  } finally {
    await connection.close();
  }
}

/** No existing gate or enrollment records may belong to the new Node. */
export async function assertFreshNode(
  db: FleetDatabase,
  nodeId: string,
): Promise<void> {
  assert.equal(
    await db
      .collection<GateRecord>('identity_enrollment_gates')
      .countDocuments({ _id: nodeId }),
    0,
  );
  for (const name of [
    'identity_installations',
    'identity_enrollment_invitations',
    'identity_enrollment_gate_operations',
  ]) {
    assert.equal(
      await db.collection(name).countDocuments({ node_id: nodeId }),
      0,
    );
  }
}

/** Read exact gate and canonical transition without exposing secret fields. */
export async function assertEmptyGate(
  db: FleetDatabase,
  snapshot: CloseGateResponse,
  completed: boolean,
): Promise<void> {
  const gate = await db
    .collection<GateRecord>('identity_enrollment_gates')
    .findOne(
      { _id: snapshot.node_id },
      {
        projection: {
          status: 1,
          version: 1,
          pending_operation_id: 1,
          bound_agent_ids: 1,
        },
      },
    );
  assert(gate);
  assert.equal(gate.status, completed ? 'OPEN' : 'CLOSED');
  assert.equal(gate.version, snapshot.version + (completed ? 1 : 0));
  assert.equal(
    gate.pending_operation_id,
    completed ? undefined : snapshot.operation_id,
  );
  assert.deepEqual(gate.bound_agent_ids, []);
  const operation = await db
    .collection<OperationRecord>('identity_enrollment_gate_operations')
    .findOne(
      { _id: snapshot.operation_id },
      {
        projection: {
          node_id: 1,
          kind: 1,
          transition: 1,
          completion: 1,
          unlinked: 1,
        },
      },
    );
  assert(operation);
  assert.equal(operation.node_id, snapshot.node_id);
  assert.equal(operation.kind, 'TRANSITION');
  assert.equal(operation.transition.version, snapshot.version);
  assert.equal(operation.transition.previous_state, 'OPEN');
  assert.equal(operation.transition.active_installation_id, undefined);
  assert.equal(operation.transition.active_binding_id, undefined);
  assert.notEqual(operation.unlinked, true);
  assert.deepEqual(
    operation.completion,
    completed
      ? { target_state: 'OPEN', resulting_version: snapshot.version + 1 }
      : undefined,
  );
  assert.equal(
    await db
      .collection('identity_installations')
      .countDocuments({ node_id: snapshot.node_id }),
    0,
  );
}

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Connection } from 'mongoose';
import { MongoUnitOfWork } from '@platform/events/infrastructure/mongodb/mongo-unit-of-work';
import {
  MongoOutboxStore,
  type MongoOutboxModel,
} from '@platform/events/infrastructure/mongodb/mongo-outbox.store';
import {
  OUTBOX_ENTRY_MODEL,
  OutboxEntrySchema,
} from '@platform/events/infrastructure/mongodb/outbox.schema';
import { MongoFleetBindingProjectionStore } from '@modules/agent-management/infrastructure/mongodb/mongo-fleet-binding-projection.store';
import { MongoFleetEnrollmentOperationStore } from '@modules/agent-management/infrastructure/mongodb/mongo-fleet-enrollment-operation.store';
import { FLEET_BINDING_PROJECTION_MIGRATION } from '@modules/agent-management/infrastructure/mongodb/migrations/fleet-binding-projection.migration';
import { FLEET_ENROLLMENT_OPERATION_MIGRATION } from '@modules/agent-management/infrastructure/mongodb/migrations/fleet-enrollment-operation.migration';
import { FLEET_BINDING_GENERATION_MIGRATION } from '@modules/agent-management/infrastructure/mongodb/migrations/fleet-binding-generation.migration';
import { SynchronizeFleetEnrollmentUseCase } from '@modules/agent-management/application/enrollment/synchronize-fleet-enrollment.use-case';
import { PrepareAgentUnlinkUseCase } from '@modules/agent-management/application/unlink/prepare-agent-unlink.use-case';
import { FinalizeAgentUnlinkUseCase } from '@modules/agent-management/application/unlink/finalize-agent-unlink.use-case';
import type { BindingIdentity } from '@modules/agent-management/application/binding/binding.types';
import type { PreparedUnlinkTarget } from '@modules/agent-management/application/unlink/agent-unlink.types';
import type { FleetInstallationView } from '@modules/agent-management/application/ports/fleet/fleet.types';

export const actor = {
  actorId: 'integration-admin',
  requestId: 'integration-request',
};
export const occurredAt = new Date('2026-11-30T00:00:00Z');

/** Real Core stores, transaction and outbox; only the external read ports are fixture-backed. */
export async function setup(connection: Connection) {
  await FLEET_BINDING_PROJECTION_MIGRATION.up(connection);
  await FLEET_ENROLLMENT_OPERATION_MIGRATION.up(connection);
  await FLEET_BINDING_GENERATION_MIGRATION.up(connection);
  const model = connection.model(OUTBOX_ENTRY_MODEL, OutboxEntrySchema);
  await model.init();
  const outbox = new MongoOutboxStore(model as unknown as MongoOutboxModel);
  const unitOfWork = new MongoUnitOfWork(connection);
  const bindings = new MongoFleetBindingProjectionStore(connection);
  const operations = new MongoFleetEnrollmentOperationStore(connection);
  const prepare = new PrepareAgentUnlinkUseCase(
    bindings,
    operations,
    unitOfWork,
  );
  const finalize = new FinalizeAgentUnlinkUseCase(
    bindings,
    operations,
    unitOfWork,
    outbox,
  );

  function syncFor(
    target: BindingIdentity,
    enrollmentOperationId: string,
    readInstallation: () => Promise<FleetInstallationView> = () =>
      Promise.resolve({
        installationId: target.installationId,
        nodeId: target.nodeId,
        status: 'ACTIVE',
        fleetBindingId: target.fleetBindingId,
      }),
  ) {
    return new SynchronizeFleetEnrollmentUseCase(
      operations,
      {
        create: () =>
          Promise.reject(new Error('not part of this component test')),
        cancel: () =>
          Promise.reject(new Error('not part of this component test')),
        getByOperation: () =>
          Promise.resolve({
            invitationId: target.invitationId,
            operationId: enrollmentOperationId,
            nodeId: target.nodeId,
            installationId: target.installationId,
            fleetBindingId: target.fleetBindingId,
            status: 'REDEEMED',
          }),
      },
      { findById: readInstallation, findActiveByNode: readInstallation },
      {
        getEligibility: () =>
          Promise.resolve({
            exists: true,
            active: true,
            hasActivePlacement: true,
          }),
      },
      bindings,
      unitOfWork,
      outbox,
    );
  }

  async function enroll(nodeId = randomUUID(), installationId = randomUUID()) {
    const invitationId = randomUUID();
    const target = {
      bindingId: `fleet:${invitationId}`,
      invitationId,
      installationId,
      nodeId,
      fleetBindingId: randomUUID(),
    };
    const enrollmentOperationId = randomUUID();
    await operations.begin({
      operationId: enrollmentOperationId,
      idempotencyHash: randomUUID(),
      fingerprint: randomUUID(),
      actorId: actor.actorId,
      nodeId,
      createdAt: occurredAt,
    });
    await unitOfWork.run((context) =>
      operations.recordInvitation(
        {
          operationId: enrollmentOperationId,
          invitationId,
          status: 'PENDING',
          updatedAt: occurredAt,
        },
        context,
      ),
    );
    const sync = syncFor(target, enrollmentOperationId);
    const response = await sync.execute({ invitationId, actor });
    assert.equal(response.status, 'BOUND');
    assert.equal(response.bindingId, target.bindingId);
    const prepared = await prepare.execute({
      bindingId: target.bindingId,
      nodeId,
      operationId: randomUUID(),
    });
    return { target, prepared, sync };
  }

  async function assertState(
    prepared: PreparedUnlinkTarget,
    state: 'active' | 'revoked',
  ) {
    const binding = await unitOfWork.run((context) =>
      bindings.findByBindingId(prepared.target.bindingId, context),
    );
    const operation = await operations.findByInvitationId(
      prepared.target.invitationId,
    );
    assert.equal(binding?.status, state);
    assert.equal(binding?.fleetBindingId, prepared.target.fleetBindingId);
    assert.equal(operation?.fleetBindingId, prepared.target.fleetBindingId);
    assert.equal(operation?.status, state === 'active' ? 'BOUND' : 'REVOKED');
    if (state === 'revoked') {
      assert.equal(binding?.revocationOperationId, prepared.operationId);
      assert.equal(operation?.revocationOperationId, prepared.operationId);
      assert.deepEqual(binding?.revokedAt, operation?.revokedAt);
    }
    assert.equal(
      await model.countDocuments({
        'fact.resource.id': prepared.target.bindingId,
        'fact.resource.sequence': 1,
      }),
      1,
    );
    assert.equal(
      await model.countDocuments({
        'fact.resource.id': prepared.target.bindingId,
        'fact.resource.sequence': 2,
      }),
      state === 'revoked' ? 1 : 0,
    );
  }

  return {
    bindings,
    operations,
    unitOfWork,
    outbox,
    prepare,
    finalize,
    enroll,
    syncFor,
    assertState,
  };
}

export type Fixture = Awaited<ReturnType<typeof setup>>;

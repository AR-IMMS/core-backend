import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Connection } from 'mongoose';
import type {
  UnitOfWorkContext,
  UnitOfWorkPort,
  OutboxWriterPort,
} from '@platform/events';
import { MongoUnitOfWork } from '../../../../src/platform/events/infrastructure/mongodb/mongo-unit-of-work';
import {
  MongoOutboxStore,
  type MongoOutboxModel,
} from '../../../../src/platform/events/infrastructure/mongodb/mongo-outbox.store';
import {
  OUTBOX_ENTRY_MODEL,
  OutboxEntrySchema,
} from '../../../../src/platform/events/infrastructure/mongodb/outbox.schema';
import { MongoFleetBindingProjectionStore } from '../../../../src/modules/agent-management/infrastructure/mongodb/mongo-fleet-binding-projection.store';
import { MongoFleetEnrollmentOperationStore } from '../../../../src/modules/agent-management/infrastructure/mongodb/mongo-fleet-enrollment-operation.store';
import { FleetGrpcClient } from '../../../../src/modules/agent-management/infrastructure/fleet/fleet-grpc-client';
import { FleetInstallationGrpcAdapter } from '../../../../src/modules/agent-management/infrastructure/fleet/fleet-installation.grpc-adapter';
import { FleetInvitationGrpcAdapter } from '../../../../src/modules/agent-management/infrastructure/fleet/fleet-invitation.grpc-adapter';
import { FleetNodeEnrollmentGateGrpcAdapter } from '../../../../src/modules/agent-management/infrastructure/fleet/fleet-node-enrollment-gate.grpc-adapter';
import { CoordinateNodeLifecycleUseCase } from '../../../../src/modules/agent-management/application/lifecycle/coordinate-node-lifecycle.use-case';
import { SynchronizeFleetEnrollmentUseCase } from '../../../../src/modules/agent-management/application/enrollment/synchronize-fleet-enrollment.use-case';
import type { AgentNodeLifecycleCoordination } from '../../../../src/modules/agent-management/contracts';
import { MongoAssetStore } from '../../../../src/modules/asset-topology/infrastructure/mongodb/mongo-asset.store';
import { MongoAssetPlacementStore } from '../../../../src/modules/asset-topology/infrastructure/mongodb/mongo-asset-placement.store';
import { MongoNodeLifecycleOperationStore } from '../../../../src/modules/asset-topology/infrastructure/mongodb/mongo-node-lifecycle-operation.store';
import {
  ASSET_MODEL,
  ASSET_TYPE_MODEL,
  ASSET_MODEL_MODEL,
  AssetSchema,
  AssetTypeSchema,
  AssetModelSchema,
} from '../../../../src/modules/asset-topology/infrastructure/mongodb/asset.schema';
import {
  ASSET_TOPOLOGY_ASSET_LOCATION_MODEL,
  AssetLocationSchema,
} from '../../../../src/modules/asset-topology/infrastructure/mongodb/asset-placement.schema';
import { NodeLifecycleOrchestrator } from '../../../../src/modules/asset-topology/application/lifecycle/node-lifecycle-orchestrator';
import { ChangeAssetMaintenanceStateUseCase } from '../../../../src/modules/asset-topology/application/assets/asset-maintenance-state.use-case';
import { GetAssetUseCase } from '../../../../src/modules/asset-topology/application/assets/asset-query.use-case';
import type { AssetId } from '../../../../src/modules/asset-topology/contracts';
import {
  docker,
  isolatedContainer,
  requireIsolatedPort,
} from './docker.driver';
import { assertIsolatedDeployment } from './isolation';

export const INJECTED_FAILURE = new Error('FM11-B test-only boundary failure');

/** Compose the production adapters against the already migrated, isolated DB.
 * No application host, new route, fake Fleet server or direct fixture DB write.
 * Read the isolated Core's existing mTLS material into memory only.
 */
export function createBoundary(conn: Connection) {
  assertIsolatedDeployment();
  requireIsolatedPort('fleet-manager', 18083, 38083);
  assert.equal(conn.db?.databaseName, 'ar_imms_core_durability_test');
  const core = isolatedContainer('core-backend');
  const pem = (file: 'core-client.crt' | 'core-client.key' | 'fleet-ca.crt') =>
    docker([
      'exec',
      core,
      '/nodejs/bin/node',
      '-e',
      'process.stdout.write(require("node:fs").readFileSync(process.argv[1]))',
      `/run/fleet/tls/${file}`,
    ]);
  const client = new FleetGrpcClient({
    target: '127.0.0.1:38083',
    clientCertificate: pem('core-client.crt'),
    clientKey: pem('core-client.key'),
    caCertificate: pem('fleet-ca.crt'),
    timeoutMs: 15_000,
    maxRetries: 0,
    maxRetryDelayMs: 1000,
  });
  // The stores intentionally expose narrow model interfaces for dependency
  // injection. Adapt the real Mongoose models at this test composition root.
  const assets = new MongoAssetStore(
    conn.model(ASSET_MODEL, AssetSchema) as unknown as ConstructorParameters<
      typeof MongoAssetStore
    >[0],
    conn.model(
      ASSET_TYPE_MODEL,
      AssetTypeSchema,
    ) as unknown as ConstructorParameters<typeof MongoAssetStore>[1],
    conn.model(
      ASSET_MODEL_MODEL,
      AssetModelSchema,
    ) as unknown as ConstructorParameters<typeof MongoAssetStore>[2],
  );
  const placements = new MongoAssetPlacementStore(
    conn.model(ASSET_TOPOLOGY_ASSET_LOCATION_MODEL, AssetLocationSchema),
  );
  const outbox = new MongoOutboxStore(
    conn.model(
      OUTBOX_ENTRY_MODEL,
      OutboxEntrySchema,
    ) as unknown as MongoOutboxModel,
  );
  const uow = new MongoUnitOfWork(conn);
  const operations = new MongoFleetEnrollmentOperationStore(conn);
  const bindings = new MongoFleetBindingProjectionStore(conn);
  const lifecycleOperations = new MongoNodeLifecycleOperationStore(conn);
  const queries = new GetAssetUseCase(assets, placements);
  const invitations = new FleetInvitationGrpcAdapter(client);
  const installations = new FleetInstallationGrpcAdapter(client);
  const gate = new FleetNodeEnrollmentGateGrpcAdapter(client);
  const coordination = new CoordinateNodeLifecycleUseCase(gate);
  const eligibility = {
    getEligibility: (nodeId: string) =>
      queries.getAgentEnrollmentNodeEligibility(nodeId as AssetId),
  };
  const synchronization = (
    writer: OutboxWriterPort = outbox,
    work: UnitOfWorkPort = uow,
  ) =>
    new SynchronizeFleetEnrollmentUseCase(
      operations,
      invitations,
      installations,
      eligibility,
      bindings,
      work,
      writer,
    );
  const maintenance = (
    fleet: AgentNodeLifecycleCoordination = coordination,
    work: UnitOfWorkPort = uow,
  ) =>
    new ChangeAssetMaintenanceStateUseCase(
      assets,
      outbox,
      () => new Date(),
      randomUUID,
      new NodeLifecycleOrchestrator(lifecycleOperations, fleet, work),
      lifecycleOperations,
      {
        matchesActiveBindingForNode: (nodeId, snapshot, context) =>
          bindings.matchesActiveForNode(nodeId, snapshot, context),
        hasActiveBindingForNode: (nodeId, context) =>
          bindings.hasActiveForNode(nodeId, context),
      },
      placements,
    );
  return {
    assets,
    placements,
    outbox,
    uow,
    operations,
    bindings,
    lifecycleOperations,
    gate,
    coordination,
    synchronization,
    maintenance,
    close: () => client.close(),
  };
}
export type Boundary = ReturnType<typeof createBoundary>;

/** Fault only after the real outbox append, or after its enclosing real commit. */
export function injectSyncFailure(
  b: Boundary,
  mode: 'rollback' | 'lost-commit',
) {
  let appended = false;
  let reached = false;
  const writer: OutboxWriterPort = {
    async append(fact, context) {
      await b.outbox.append(fact, context);
      appended = true;
      if (mode === 'rollback') {
        reached = true;
        throw INJECTED_FAILURE;
      }
    },
  };
  const work: UnitOfWorkPort = {
    async run<T>(
      operation: (ctx: UnitOfWorkContext) => Promise<T>,
    ): Promise<T> {
      appended = false;
      const result = await b.uow.run(operation);
      if (mode === 'lost-commit' && appended) {
        reached = true;
        throw INJECTED_FAILURE;
      }
      return result;
    },
  };
  return { sync: b.synchronization(writer, work), reached: () => reached };
}

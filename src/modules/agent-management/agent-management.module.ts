import { forwardRef, Module } from '@nestjs/common';
import { OUTBOX_WRITER_PORT, UNIT_OF_WORK_PORT } from '@platform/events';
import type { OutboxWriterPort, UnitOfWorkPort } from '@platform/events';
import { AssetTopologyModule } from '@modules/asset-topology/asset-topology.module';
import {
  ASSET_TOPOLOGY_AGENT_PROJECTION_PORT,
  ASSET_TOPOLOGY_ASSET_QUERIES_PORT,
  ASSET_TOPOLOGY_BATCH_QUERIES_PORT,
  type AssetAgentProjectionCommands,
  type AssetId,
  type AssetTopologyAssetQueries,
  type AssetTopologyBatchQueries,
} from '@modules/asset-topology/contracts';
import {
  AGENT_BINDING_COMMANDS_PORT,
  AGENT_BINDING_QUERIES_PORT,
  AGENT_LIFECYCLE_CASCADE_PORT,
  AGENT_NODE_LIFECYCLE_COORDINATION_PORT,
  type AgentBindingQueries,
  type AgentLifecycleCascadePort,
  type AgentNodeLifecycleCoordination,
} from './contracts';
import { NODE_ELIGIBILITY_PORT } from './application/ports/node-eligibility.port';
import type { NodeEligibilityPort } from './application/ports/node-eligibility.port';
import { FLEET_INVITATION_PORT } from './application/ports/fleet/fleet-invitation.port';
import type { FleetInvitationPort } from './application/ports/fleet/fleet-invitation.port';
import { FLEET_INSTALLATION_PORT } from './application/ports/fleet/fleet-installation.port';
import type { FleetInstallationPort } from './application/ports/fleet/fleet-installation.port';
import {
  FLEET_REVOCATION_PORT,
  type FleetRevocationPort,
} from './application/ports/fleet/fleet-revocation.port';
import {
  FLEET_CONFIGURATION_PORT,
  type FleetConfigurationPort,
} from './application/ports/fleet/fleet-configuration.port';
import {
  FLEET_ROLLOUT_PORT,
  type FleetRolloutPort,
} from './application/ports/fleet/fleet-rollout.port';
import {
  FLEET_OPERATIONS_PORT,
  type FleetOperationsPort,
} from './application/ports/fleet/fleet-operations.port';
import {
  FLEET_RUNTIME_PORT,
  type FleetRuntimePort,
} from './application/ports/fleet/fleet-runtime.port';
import {
  FLEET_INVENTORY_SUMMARY_PORT,
  type FleetInventorySummaryPort,
} from './application/ports/fleet/fleet-inventory-summary.port';
import { FleetAuditEmitter } from './application/fleet/fleet-audit-emitter';
import { FleetConfigurationService } from './application/fleet/fleet-configuration.service';
import { FleetRolloutService } from './application/fleet/fleet-rollout.service';
import { FleetOperationsService } from './application/fleet/fleet-operations.service';
import { FleetRuntimeService } from './application/fleet/fleet-runtime.service';
import { FleetConfigurationController } from './presentation/fleet-management/fleet-configuration.controller';
import { FleetRolloutController } from './presentation/fleet-management/fleet-rollout.controller';
import { FleetOperationsController } from './presentation/fleet-management/fleet-operations.controller';
import { FleetRuntimeController } from './presentation/fleet-management/fleet-runtime.controller';
import { BINDING_PROJECTION_PORT } from './application/binding/binding-projection.port';
import type { BindingProjectionPort } from './application/binding/binding-projection.port';
import { RequestFleetInvitationUseCase } from './application/enrollment/request-fleet-invitation.use-case';
import { CancelFleetInvitationUseCase } from './application/enrollment/cancel-fleet-invitation.use-case';
import { HandleEnrollmentCompletedUseCase } from './application/enrollment/handle-enrollment-completed.use-case';
import { UnlinkAgentBindingUseCase } from './application/unlink/unlink-agent-binding.use-case';
import { FleetRevocationOutboxConsumer } from './application/revocation/fleet-revocation-outbox.consumer';
import { FleetInvitationController } from './presentation/fleet-enrollment/fleet-invitation.controller';
import { FleetBootstrapController } from './presentation/fleet-bootstrap/fleet-bootstrap.controller';
import {
  FleetBindingController,
  FleetInstallationController,
  FleetOperationController,
} from './presentation/fleet-enrollment/fleet-management.controllers';
import {
  FLEET_BINDING_READ_PORT,
  FLEET_INSTALLATION_LIST_PORT,
  type FleetBindingReadPort,
  type FleetInstallationListPort,
} from './application/queries/fleet-read.port';
import {
  FleetBindingQueries,
  FleetInstallationQueries,
} from './application/queries/fleet-queries';
import { GetFleetInventorySummaryUseCase } from './application/queries/fleet-inventory-summary.query';
import { GetFleetOperationUseCase } from './application/operations/fleet-operation.use-cases';
import { MongoFleetBindingReadStore } from './infrastructure/mongodb/mongo-fleet-binding-read.store';
import { FleetManagerAdapterModule } from './infrastructure/fleet/fleet-manager-adapter.module';
import { MongoFleetBindingProjectionStore } from './infrastructure/mongodb/mongo-fleet-binding-projection.store';
import {
  EnrollmentEventHandler,
  EnrollmentEventIngress,
} from './presentation/restate/enrollment-event.handler';

@Module({
  imports: [forwardRef(() => AssetTopologyModule), FleetManagerAdapterModule],
  controllers: [
    FleetInvitationController,
    FleetInstallationController,
    FleetBindingController,
    FleetOperationController,
    FleetConfigurationController,
    FleetRolloutController,
    FleetOperationsController,
    FleetRuntimeController,
    FleetBootstrapController,
  ],
  providers: [
    EnrollmentEventHandler,
    EnrollmentEventIngress,
    MongoFleetBindingReadStore,
    {
      provide: FLEET_BINDING_READ_PORT,
      useExisting: MongoFleetBindingReadStore,
    },
    MongoFleetBindingProjectionStore,
    {
      provide: BINDING_PROJECTION_PORT,
      useExisting: MongoFleetBindingProjectionStore,
    },
    {
      provide: FleetBindingQueries,
      useFactory: (bindings: FleetBindingReadPort) =>
        new FleetBindingQueries(bindings),
      inject: [FLEET_BINDING_READ_PORT],
    },
    {
      provide: FleetInstallationQueries,
      useFactory: (
        installations: FleetInstallationPort,
        pages: FleetInstallationListPort,
        bindings: FleetBindingReadPort,
        assets: AssetTopologyBatchQueries,
      ) => new FleetInstallationQueries(installations, pages, bindings, assets),
      inject: [
        FLEET_INSTALLATION_PORT,
        FLEET_INSTALLATION_LIST_PORT,
        FLEET_BINDING_READ_PORT,
        ASSET_TOPOLOGY_BATCH_QUERIES_PORT,
      ],
    },
    {
      provide: GetFleetInventorySummaryUseCase,
      useFactory: (summaryPort: FleetInventorySummaryPort) =>
        new GetFleetInventorySummaryUseCase(summaryPort),
      inject: [FLEET_INVENTORY_SUMMARY_PORT],
    },
    {
      provide: GetFleetOperationUseCase,
      useFactory: (fleetOperations: FleetOperationsPort) =>
        new GetFleetOperationUseCase(fleetOperations),
      inject: [FLEET_OPERATIONS_PORT],
    },
    {
      provide: FleetAuditEmitter,
      useFactory: (unitOfWork: UnitOfWorkPort, outbox: OutboxWriterPort) =>
        new FleetAuditEmitter(unitOfWork, outbox),
      inject: [UNIT_OF_WORK_PORT, OUTBOX_WRITER_PORT],
    },
    {
      provide: FleetConfigurationService,
      useFactory: (port: FleetConfigurationPort, audit: FleetAuditEmitter) =>
        new FleetConfigurationService(port, audit),
      inject: [FLEET_CONFIGURATION_PORT, FleetAuditEmitter],
    },
    {
      provide: FleetRolloutService,
      useFactory: (port: FleetRolloutPort, audit: FleetAuditEmitter) =>
        new FleetRolloutService(port, audit),
      inject: [FLEET_ROLLOUT_PORT, FleetAuditEmitter],
    },
    {
      provide: FleetOperationsService,
      useFactory: (port: FleetOperationsPort, audit: FleetAuditEmitter) =>
        new FleetOperationsService(port, audit),
      inject: [FLEET_OPERATIONS_PORT, FleetAuditEmitter],
    },
    {
      provide: FleetRuntimeService,
      useFactory: (
        runtimePort: FleetRuntimePort,
        configPort: FleetConfigurationPort,
      ) => new FleetRuntimeService(runtimePort, configPort),
      inject: [FLEET_RUNTIME_PORT, FLEET_CONFIGURATION_PORT],
    },
    {
      provide: NODE_ELIGIBILITY_PORT,
      useFactory: (assets: AssetTopologyAssetQueries): NodeEligibilityPort => ({
        getEligibility: (nodeId) =>
          assets.getAgentEnrollmentNodeEligibility(nodeId as AssetId),
      }),
      inject: [ASSET_TOPOLOGY_ASSET_QUERIES_PORT],
    },
    {
      provide: RequestFleetInvitationUseCase,
      useFactory: (
        nodes: NodeEligibilityPort,
        bindings: BindingProjectionPort,
        fleetInstallations: FleetInstallationPort,
        fleetInvitations: FleetInvitationPort,
        unitOfWork: UnitOfWorkPort,
        outbox: OutboxWriterPort,
      ) =>
        new RequestFleetInvitationUseCase(
          nodes,
          bindings,
          fleetInstallations,
          fleetInvitations,
          unitOfWork,
          outbox,
        ),
      inject: [
        NODE_ELIGIBILITY_PORT,
        BINDING_PROJECTION_PORT,
        FLEET_INSTALLATION_PORT,
        FLEET_INVITATION_PORT,
        UNIT_OF_WORK_PORT,
        OUTBOX_WRITER_PORT,
      ],
    },
    {
      provide: CancelFleetInvitationUseCase,
      useFactory: (
        fleetInvitations: FleetInvitationPort,
        unitOfWork: UnitOfWorkPort,
        outbox: OutboxWriterPort,
      ) =>
        new CancelFleetInvitationUseCase(fleetInvitations, unitOfWork, outbox),
      inject: [FLEET_INVITATION_PORT, UNIT_OF_WORK_PORT, OUTBOX_WRITER_PORT],
    },
    {
      provide: HandleEnrollmentCompletedUseCase,
      useFactory: (
        nodes: NodeEligibilityPort,
        bindings: BindingProjectionPort,
        unitOfWork: UnitOfWorkPort,
        outbox: OutboxWriterPort,
        assetAgentProjection: AssetAgentProjectionCommands,
      ) =>
        new HandleEnrollmentCompletedUseCase(
          nodes,
          bindings,
          unitOfWork,
          outbox,
          undefined,
          undefined,
          assetAgentProjection,
        ),
      inject: [
        NODE_ELIGIBILITY_PORT,
        BINDING_PROJECTION_PORT,
        UNIT_OF_WORK_PORT,
        OUTBOX_WRITER_PORT,
        ASSET_TOPOLOGY_AGENT_PROJECTION_PORT,
      ],
    },
    {
      provide: UnlinkAgentBindingUseCase,
      useFactory: (
        bindings: BindingProjectionPort,
        unitOfWork: UnitOfWorkPort,
        outbox: OutboxWriterPort,
        assetAgentProjection: AssetAgentProjectionCommands,
      ) =>
        new UnlinkAgentBindingUseCase(
          bindings,
          unitOfWork,
          outbox,
          undefined,
          undefined,
          assetAgentProjection,
        ),
      inject: [
        BINDING_PROJECTION_PORT,
        UNIT_OF_WORK_PORT,
        OUTBOX_WRITER_PORT,
        ASSET_TOPOLOGY_AGENT_PROJECTION_PORT,
      ],
    },
    {
      provide: AGENT_BINDING_COMMANDS_PORT,
      useExisting: UnlinkAgentBindingUseCase,
    },
    {
      provide: FleetRevocationOutboxConsumer,
      useFactory: (revocations: FleetRevocationPort) =>
        new FleetRevocationOutboxConsumer(revocations),
      inject: [FLEET_REVOCATION_PORT],
    },
    {
      provide: AGENT_BINDING_QUERIES_PORT,
      useFactory: (
        fleetBindings: BindingProjectionPort,
      ): AgentBindingQueries => ({
        matchesActiveBindingForNode: (nodeId, snapshot, context) =>
          fleetBindings.matchesActiveForNode(nodeId, snapshot, context),
        hasActiveBindingForNode: (nodeId, context) =>
          fleetBindings.hasActiveForNode(nodeId, context),
        findActiveBindingForNode: async (nodeId, context) => {
          const active = await fleetBindings.findActiveForNode?.(
            nodeId,
            context,
          );
          if (!active) return null;
          return {
            bindingId: active.bindingId,
            invitationId: active.invitationId,
            installationId: active.installationId,
            fleetBindingId: active.fleetBindingId,
            source: active.source,
          };
        },
      }),
      inject: [BINDING_PROJECTION_PORT],
    },
    /** Transitional Step 2->3 shim until Step 3 removes NodeLifecycleOrchestrator in asset-topology. */
    {
      provide: AGENT_NODE_LIFECYCLE_COORDINATION_PORT,
      useValue: {
        closeEnrollmentGate: (input) =>
          Promise.resolve({
            nodeId: input.nodeId,
            operationId: input.operationId,
            version: 1,
            previousState: 'OPEN',
            activeBinding: null,
          }),
        completeEnrollmentGate: () => Promise.resolve(),
      } satisfies AgentNodeLifecycleCoordination,
    },
    /** Transitional Step 2->3 shim until Step 3 switches asset-topology directly to AGENT_BINDING_COMMANDS_PORT. */
    {
      provide: AGENT_LIFECYCLE_CASCADE_PORT,
      useFactory: (
        unlink: UnlinkAgentBindingUseCase,
        unitOfWork: UnitOfWorkPort,
      ): AgentLifecycleCascadePort => ({
        isCascadeUnlinkAvailable: () => true,
        executeCascade: async (input) => {
          const reason =
            input.action === 'UNMAP'
              ? 'ASSET_UNMAPPED'
              : input.action === 'RETIRE'
                ? 'ASSET_RETIRED'
                : 'ASSET_PURGED';
          await unitOfWork.run((ctx) =>
            unlink.revokeNodeAgentInTx(
              {
                nodeId: input.nodeId,
                reason,
                actorId: input.actor.actorId,
                requestId: input.actor.requestId,
              },
              ctx,
            ),
          );
          return { status: 'COMPLETED' };
        },
      }),
      inject: [UnlinkAgentBindingUseCase, UNIT_OF_WORK_PORT],
    },
  ],
  exports: [
    EnrollmentEventHandler,
    EnrollmentEventIngress,
    FleetRevocationOutboxConsumer,
    AGENT_BINDING_QUERIES_PORT,
    AGENT_BINDING_COMMANDS_PORT,
    AGENT_NODE_LIFECYCLE_COORDINATION_PORT,
    AGENT_LIFECYCLE_CASCADE_PORT,
  ],
})
export class AgentManagementModule {}

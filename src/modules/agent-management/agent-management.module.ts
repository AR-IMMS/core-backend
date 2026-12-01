import { forwardRef, Module } from '@nestjs/common';
import { OUTBOX_WRITER_PORT, UNIT_OF_WORK_PORT } from '@platform/events';
import type { OutboxWriterPort, UnitOfWorkPort } from '@platform/events';
import { AssetTopologyModule } from '@modules/asset-topology/asset-topology.module';
import { ASSET_TOPOLOGY_ASSET_QUERIES_PORT } from '@modules/asset-topology/contracts';
import type {
  AssetId,
  AssetTopologyAssetQueries,
} from '@modules/asset-topology/contracts';
import {
  AGENT_BINDING_QUERIES_PORT,
  AGENT_NODE_LIFECYCLE_COORDINATION_PORT,
} from './contracts';
import type { AgentBindingQueries } from './contracts';
import { NODE_ELIGIBILITY_PORT } from './application/ports/node-eligibility.port';
import type { NodeEligibilityPort } from './application/ports/node-eligibility.port';
import { FLEET_INVITATION_PORT } from './application/ports/fleet/fleet-invitation.port';
import type { FleetInvitationPort } from './application/ports/fleet/fleet-invitation.port';
import { FLEET_INSTALLATION_PORT } from './application/ports/fleet/fleet-installation.port';
import type { FleetInstallationPort } from './application/ports/fleet/fleet-installation.port';
import { ENROLLMENT_OPERATION_PORT } from './application/enrollment/enrollment-operation.port';
import type { EnrollmentOperationPort } from './application/enrollment/enrollment-operation.port';
import { BINDING_PROJECTION_PORT } from './application/binding/binding-projection.port';
import type { BindingProjectionPort } from './application/binding/binding-projection.port';
import { RequestFleetInvitationUseCase } from './application/enrollment/request-fleet-invitation.use-case';
import { SynchronizeFleetEnrollmentUseCase } from './application/enrollment/synchronize-fleet-enrollment.use-case';
import { PrepareAgentUnlinkUseCase } from './application/unlink/prepare-agent-unlink.use-case';
import { FinalizeAgentUnlinkUseCase } from './application/unlink/finalize-agent-unlink.use-case';
import { CoordinateNodeLifecycleUseCase } from './application/lifecycle/coordinate-node-lifecycle.use-case';
import { FleetInvitationController } from './presentation/fleet-enrollment/fleet-invitation.controller';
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
  GetFleetInvitationUseCase,
} from './application/queries/fleet-queries';
import {
  FLEET_OPERATION_PORT,
  type FleetOperationPort,
} from './application/operations/fleet-operation.port';
import {
  RequestAgentUnlinkUseCase,
  GetFleetOperationUseCase,
} from './application/operations/fleet-operation.use-cases';
import { RestateFleetOperationAdapter } from './infrastructure/restate/restate-fleet-operation.adapter';
import { MongoFleetBindingReadStore } from './infrastructure/mongodb/mongo-fleet-binding-read.store';
import { FleetOperationSubmissionService } from './presentation/restate/fleet-operation-submission.service';
import {
  ASSET_TOPOLOGY_BATCH_QUERIES_PORT,
  type AssetTopologyBatchQueries,
} from '@modules/asset-topology/contracts';
import { FleetManagerAdapterModule } from './infrastructure/fleet/fleet-manager-adapter.module';
import { MongoFleetEnrollmentOperationStore } from './infrastructure/mongodb/mongo-fleet-enrollment-operation.store';
import { MongoFleetBindingProjectionStore } from './infrastructure/mongodb/mongo-fleet-binding-projection.store';

import { TERMINAL_UNLINK_OUTCOME_PORT } from './application/operations/terminal-unlink-outcome.port';
import { MongoTerminalUnlinkOutcomeStore } from './infrastructure/mongodb/mongo-terminal-unlink-outcome.store';
import { AgentUnlinkWorkflow } from './presentation/restate/agent-unlink.workflow';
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
  ],
  providers: [
    MongoTerminalUnlinkOutcomeStore,
    {
      provide: TERMINAL_UNLINK_OUTCOME_PORT,
      useExisting: MongoTerminalUnlinkOutcomeStore,
    },
    AgentUnlinkWorkflow,
    EnrollmentEventHandler,
    EnrollmentEventIngress,
    FleetOperationSubmissionService,
    MongoFleetBindingReadStore,
    {
      provide: FLEET_BINDING_READ_PORT,
      useExisting: MongoFleetBindingReadStore,
    },
    RestateFleetOperationAdapter,
    {
      provide: FLEET_OPERATION_PORT,
      useExisting: RestateFleetOperationAdapter,
    },
    {
      provide: GetFleetInvitationUseCase,
      useFactory: (
        ops: EnrollmentOperationPort,
        invites: FleetInvitationPort,
      ) => new GetFleetInvitationUseCase(ops, invites),
      inject: [ENROLLMENT_OPERATION_PORT, FLEET_INVITATION_PORT],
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
      provide: RequestAgentUnlinkUseCase,
      useFactory: (
        bindings: FleetBindingReadPort,
        prepare: PrepareAgentUnlinkUseCase,
        operations: FleetOperationPort,
      ) => new RequestAgentUnlinkUseCase(bindings, prepare, operations),
      inject: [
        FLEET_BINDING_READ_PORT,
        PrepareAgentUnlinkUseCase,
        FLEET_OPERATION_PORT,
      ],
    },
    {
      provide: GetFleetOperationUseCase,
      useFactory: (
        operations: FleetOperationPort,
        bindings: FleetBindingReadPort,
      ) => new GetFleetOperationUseCase(operations, bindings),
      inject: [FLEET_OPERATION_PORT, FLEET_BINDING_READ_PORT],
    },
    {
      provide: PrepareAgentUnlinkUseCase,
      useFactory: (
        bindings: BindingProjectionPort,
        operations: EnrollmentOperationPort,
        unitOfWork: UnitOfWorkPort,
      ) => new PrepareAgentUnlinkUseCase(bindings, operations, unitOfWork),
      inject: [
        BINDING_PROJECTION_PORT,
        ENROLLMENT_OPERATION_PORT,
        UNIT_OF_WORK_PORT,
      ],
    },
    {
      provide: FinalizeAgentUnlinkUseCase,
      useFactory: (
        bindings: BindingProjectionPort,
        operations: EnrollmentOperationPort,
        unitOfWork: UnitOfWorkPort,
        outbox: OutboxWriterPort,
      ) =>
        new FinalizeAgentUnlinkUseCase(
          bindings,
          operations,
          unitOfWork,
          outbox,
        ),
      inject: [
        BINDING_PROJECTION_PORT,
        ENROLLMENT_OPERATION_PORT,
        UNIT_OF_WORK_PORT,
        OUTBOX_WRITER_PORT,
      ],
    },
    CoordinateNodeLifecycleUseCase,
    {
      provide: AGENT_NODE_LIFECYCLE_COORDINATION_PORT,
      useExisting: CoordinateNodeLifecycleUseCase,
    },
    MongoFleetEnrollmentOperationStore,
    MongoFleetBindingProjectionStore,
    {
      provide: BINDING_PROJECTION_PORT,
      useExisting: MongoFleetBindingProjectionStore,
    },
    {
      provide: ENROLLMENT_OPERATION_PORT,
      useExisting: MongoFleetEnrollmentOperationStore,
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
      }),
      inject: [BINDING_PROJECTION_PORT],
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
        operations: EnrollmentOperationPort,
        unitOfWork: UnitOfWorkPort,
        outbox: OutboxWriterPort,
      ) =>
        new RequestFleetInvitationUseCase(
          nodes,
          bindings,
          fleetInstallations,
          fleetInvitations,
          operations,
          unitOfWork,
          outbox,
        ),
      inject: [
        NODE_ELIGIBILITY_PORT,
        BINDING_PROJECTION_PORT,
        FLEET_INSTALLATION_PORT,
        FLEET_INVITATION_PORT,
        ENROLLMENT_OPERATION_PORT,
        UNIT_OF_WORK_PORT,
        OUTBOX_WRITER_PORT,
      ],
    },
    {
      provide: SynchronizeFleetEnrollmentUseCase,
      useFactory: (
        operations: EnrollmentOperationPort,
        invitations: FleetInvitationPort,
        installations: FleetInstallationPort,
        nodes: NodeEligibilityPort,
        bindings: BindingProjectionPort,
        unitOfWork: UnitOfWorkPort,
        outbox: OutboxWriterPort,
      ) =>
        new SynchronizeFleetEnrollmentUseCase(
          operations,
          invitations,
          installations,
          nodes,
          bindings,
          unitOfWork,
          outbox,
        ),
      inject: [
        ENROLLMENT_OPERATION_PORT,
        FLEET_INVITATION_PORT,
        FLEET_INSTALLATION_PORT,
        NODE_ELIGIBILITY_PORT,
        BINDING_PROJECTION_PORT,
        UNIT_OF_WORK_PORT,
        OUTBOX_WRITER_PORT,
      ],
    },
  ],
  exports: [
    AgentUnlinkWorkflow,
    EnrollmentEventHandler,
    EnrollmentEventIngress,
    FleetOperationSubmissionService,
    AGENT_BINDING_QUERIES_PORT,
    AGENT_NODE_LIFECYCLE_COORDINATION_PORT,
  ],
})
export class AgentManagementModule {}

import { forwardRef, Logger, Module } from '@nestjs/common';
import { OUTBOX_WRITER_PORT, UNIT_OF_WORK_PORT } from '@platform/events';
import type { OutboxWriterPort, UnitOfWorkPort } from '@platform/events';
import { NatsJetStreamService } from '@platform/nats';
import {
  REALTIME_EVENT_PUBLISHER_PORT,
  type PlatformRealtimePublisherPort,
} from '@platform/realtime';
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
  type AgentBindingQueries,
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
import { HandleAgentUninstalledUseCase } from './application/revocation/handle-agent-uninstalled.use-case';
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
  FleetInvitationQueries,
} from './application/queries/fleet-queries';
import { GetFleetInventorySummaryUseCase } from './application/queries/fleet-inventory-summary.query';
import { MongoFleetBindingReadStore } from './infrastructure/mongodb/mongo-fleet-binding-read.store';
import { FleetManagerAdapterModule } from './infrastructure/fleet/fleet-manager-adapter.module';
import { MongoFleetBindingProjectionStore } from './infrastructure/mongodb/mongo-fleet-binding-projection.store';
import { FleetEnrollmentNatsConsumer } from './infrastructure/nats/fleet-enrollment-nats.consumer';
import { FleetAgentHardwareNatsConsumer } from './infrastructure/nats/fleet-agent-hardware-nats.consumer';
import { FleetAgentUninstallNatsConsumer } from './infrastructure/nats/fleet-agent-uninstall-nats.consumer';
import { FleetAgentDiscoveryNatsConsumer } from './infrastructure/nats/fleet-agent-discovery-nats.consumer';
import { FleetRealtimeBridgeConsumer } from './infrastructure/nats/fleet-realtime-bridge.consumer';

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
    FleetEnrollmentNatsConsumer,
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
      provide: FleetInvitationQueries,
      useFactory: (
        invitations: FleetInvitationPort,
        assets: AssetTopologyBatchQueries,
      ) => new FleetInvitationQueries(invitations, assets),
      inject: [FLEET_INVITATION_PORT, ASSET_TOPOLOGY_BATCH_QUERIES_PORT],
    },
    {
      provide: GetFleetInventorySummaryUseCase,
      useFactory: (summaryPort: FleetInventorySummaryPort) =>
        new GetFleetInventorySummaryUseCase(summaryPort),
      inject: [FLEET_INVENTORY_SUMMARY_PORT],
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
        realtime?: PlatformRealtimePublisherPort,
      ) =>
        new HandleEnrollmentCompletedUseCase(
          nodes,
          bindings,
          unitOfWork,
          outbox,
          undefined,
          undefined,
          assetAgentProjection,
          realtime,
        ),
      inject: [
        NODE_ELIGIBILITY_PORT,
        BINDING_PROJECTION_PORT,
        UNIT_OF_WORK_PORT,
        OUTBOX_WRITER_PORT,
        ASSET_TOPOLOGY_AGENT_PROJECTION_PORT,
        { token: REALTIME_EVENT_PUBLISHER_PORT, optional: true },
      ],
    },
    {
      provide: UnlinkAgentBindingUseCase,
      useFactory: (
        bindings: BindingProjectionPort,
        unitOfWork: UnitOfWorkPort,
        outbox: OutboxWriterPort,
        assetAgentProjection: AssetAgentProjectionCommands,
        fleetRevocations: FleetRevocationPort,
        realtime?: PlatformRealtimePublisherPort,
      ) => {
        const logger = new Logger('UnlinkAgentBindingUseCase');
        return new UnlinkAgentBindingUseCase(
          bindings,
          unitOfWork,
          outbox,
          undefined,
          undefined,
          assetAgentProjection,
          fleetRevocations,
          2_500,
          (binding, error) => {
            logger.warn(
              `Best-effort sync Fleet revocation failed for binding=${binding.bindingId} agent=${binding.installationId}; relying on NATS outbox retry: ${error instanceof Error ? error.message : String(error)}`,
            );
          },
          realtime,
        );
      },
      inject: [
        BINDING_PROJECTION_PORT,
        UNIT_OF_WORK_PORT,
        OUTBOX_WRITER_PORT,
        ASSET_TOPOLOGY_AGENT_PROJECTION_PORT,
        FLEET_REVOCATION_PORT,
        { token: REALTIME_EVENT_PUBLISHER_PORT, optional: true },
      ],
    },
    {
      provide: AGENT_BINDING_COMMANDS_PORT,
      useExisting: UnlinkAgentBindingUseCase,
    },
    {
      provide: FleetRevocationOutboxConsumer,
      useFactory: (
        revocations: FleetRevocationPort,
        nats?: NatsJetStreamService,
        realtime?: PlatformRealtimePublisherPort,
      ) => new FleetRevocationOutboxConsumer(revocations, nats, realtime),
      inject: [
        FLEET_REVOCATION_PORT,
        { token: NatsJetStreamService, optional: true },
        { token: REALTIME_EVENT_PUBLISHER_PORT, optional: true },
      ],
    },
    {
      provide: HandleAgentUninstalledUseCase,
      useFactory: (
        bindings: BindingProjectionPort,
        unitOfWork: UnitOfWorkPort,
        outbox: OutboxWriterPort,
        assetAgentProjection: AssetAgentProjectionCommands,
        realtime?: PlatformRealtimePublisherPort,
      ) =>
        new HandleAgentUninstalledUseCase(
          bindings,
          unitOfWork,
          outbox,
          assetAgentProjection,
          realtime,
        ),
      inject: [
        BINDING_PROJECTION_PORT,
        UNIT_OF_WORK_PORT,
        OUTBOX_WRITER_PORT,
        ASSET_TOPOLOGY_AGENT_PROJECTION_PORT,
        { token: REALTIME_EVENT_PUBLISHER_PORT, optional: true },
      ],
    },
    FleetAgentUninstallNatsConsumer,
    FleetAgentDiscoveryNatsConsumer,
    FleetAgentHardwareNatsConsumer,
    FleetRealtimeBridgeConsumer,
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
  ],
  exports: [
    FleetRevocationOutboxConsumer,
    AGENT_BINDING_QUERIES_PORT,
    AGENT_BINDING_COMMANDS_PORT,
  ],
})
export class AgentManagementModule {}

import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { TopologyUseCases } from './application/topology/topology-use-cases';
import { TOPOLOGY_STORE } from './application/topology/topology-store.token';
import { MongoTopologyStore } from './infrastructure/mongodb/mongo-topology.store';
import {
  TOPOLOGY_DATA_CENTER_MODEL,
  TOPOLOGY_ROOM_MODEL,
  TOPOLOGY_SITE_MODEL,
  TOPOLOGY_RACK_MODEL,
  TOPOLOGY_RACK_LOCATION_MODEL,
  TopologyDataCenterSchema,
  TopologyRoomSchema,
  TopologySiteSchema,
  TopologyRackSchema,
  TopologyRackLocationSchema,
} from './infrastructure/mongodb/topology.schema';
import { TopologyController } from './presentation/topology.controller';
import { RackController } from './presentation/racks/rack.controller';
import { RackManagementUseCases } from './application/racks/rack-management.use-case';
import { RackQueryUseCase } from './application/racks/rack-query.use-case';
import { RACK_STORE } from './application/racks/rack-store.token';
import { MongoRackStore } from './infrastructure/mongodb/mongo-rack.store';
import {
  ASSET_CATALOG_STORE,
  ASSET_STORE,
} from './application/assets/asset-store.token';
import { MongoAssetStore } from './infrastructure/mongodb/mongo-asset.store';
import {
  ASSET_MODEL,
  ASSET_MODEL_MODEL,
  ASSET_TYPE_MODEL,
  AssetModelSchema,
  AssetSchema,
  AssetTypeSchema,
} from './infrastructure/mongodb/asset.schema';
import { RegisterAssetUseCase } from './application/assets/asset-registration.use-case';
import { UpdateAssetUseCase } from './application/assets/asset-update.use-case';
import {
  GetAssetUseCase,
  ListAssetModelsUseCase,
  ListAssetsUseCase,
} from './application/assets/asset-query.use-case';
import {
  ASSET_GRAPH_QUERIES_PORT,
  ASSET_LIFECYCLE_CASCADE_EXECUTOR_PORT,
  ASSET_TOPOLOGY_AGENT_PROJECTION_PORT,
  ASSET_TOPOLOGY_ASSET_QUERIES_PORT,
  ASSET_TOPOLOGY_BATCH_QUERIES_PORT,
  ASSET_TOPOLOGY_MAINTENANCE_COMMANDS_PORT,
  ASSET_TOPOLOGY_RACK_QUERIES_PORT,
} from './contracts';
import {
  ASSET_TOPOLOGY_GRAPH_RELATION_MODEL,
  ASSET_TOPOLOGY_WORKLOAD_MODEL,
  AssetGraphRelationSchema,
  AssetWorkloadSchema,
} from './infrastructure/mongodb/asset-graph.schema';
import {
  ASSET_GRAPH_CLOCK,
  ASSET_GRAPH_ID_GENERATOR,
  ASSET_GRAPH_STORE,
} from './application/graph/asset-graph-store.token';
import { MongoAssetGraphStore } from './infrastructure/mongodb/mongo-asset-graph.store';
import { AssetGraphService } from './application/graph/asset-graph.service';
import { AssetGraphController } from './presentation/graph/asset-graph.controller';
import { ChangeAssetMaintenanceStateUseCase } from './application/assets/asset-maintenance-state.use-case';
import { AssetReadController } from './presentation/assets/asset-read.controller';
import { AssetModelReadController } from './presentation/assets/asset-model-read.controller';
import { AssetWriteController } from './presentation/assets/asset-write.controller';
import { AssetPlacementController } from './presentation/assets/asset-placement.controller';
import {
  ASSET_TOPOLOGY_ASSET_LOCATION_MODEL,
  AssetLocationSchema,
} from './infrastructure/mongodb/asset-placement.schema';
import { ASSET_PLACEMENT_STORE } from './application/placements/asset-placement-store.token';
import { MongoAssetPlacementStore } from './infrastructure/mongodb/mongo-asset-placement.store';
import { AssetPlacementManagementUseCases } from './application/placements/asset-placement-management.use-case';
import { randomUUID } from 'node:crypto';
import {
  ASSET_CLOCK,
  ASSET_ID_GENERATOR,
} from './application/assets/asset-runtime.token';
import { QR_MAPPING_STORE } from './application/qr/qr-mapping-store.token';
import { QrMappingUseCases } from './application/qr/qr-mapping.use-cases';
import { MongoQrMappingStore } from './infrastructure/mongodb/mongo-qr-mapping.store';
import {
  QR_MAPPING_MODEL,
  QrMappingSchema,
} from './infrastructure/mongodb/qr-mapping.schema';
import { QrMappingController } from './presentation/qr/qr-mapping.controller';
import { ExportAssetLabelsUseCase } from './application/labels/export-asset-labels.use-case';
import { LABEL_DOCUMENT_RENDERER } from './application/labels/label-document-renderer.port';
import { LabelDocumentRenderer } from './infrastructure/labels/label-document.renderer';
import { LabelExportController } from './presentation/labels/label-export.controller';
import {
  RACK_CLOCK,
  RACK_ID_GENERATOR,
} from './application/racks/rack-runtime.token';
import { AgentManagementModule } from '@modules/agent-management/agent-management.module';
import { RetireAssetUseCase } from './application/assets/retire-asset.use-case';
import { UnretireAssetUseCase } from './application/assets/unretire-asset.use-case';
import { PurgeAssetUseCase } from './application/assets/purge-asset.use-case';
import { NODE_LIFECYCLE_OPERATION_PORT } from './application/lifecycle/node-lifecycle-operation.port';
import { MongoNodeLifecycleOperationStore } from './infrastructure/mongodb/mongo-node-lifecycle-operation.store';
import { NodeLifecycleOrchestrator } from './application/lifecycle/node-lifecycle-orchestrator';
import { AssetLifecycleCascadeExecutor } from './application/lifecycle/asset-lifecycle-cascade-executor';
import { NodeLifecycleOperationController } from './presentation/assets/node-lifecycle-operation.controller';

/** Asset & Topology's Dashboard API and owned persistence adapters. */
@Module({
  imports: [
    forwardRef(() => AgentManagementModule),
    MongooseModule.forFeature([
      { name: TOPOLOGY_DATA_CENTER_MODEL, schema: TopologyDataCenterSchema },
      { name: TOPOLOGY_SITE_MODEL, schema: TopologySiteSchema },
      { name: TOPOLOGY_ROOM_MODEL, schema: TopologyRoomSchema },
      { name: TOPOLOGY_RACK_MODEL, schema: TopologyRackSchema },
      {
        name: TOPOLOGY_RACK_LOCATION_MODEL,
        schema: TopologyRackLocationSchema,
      },
      { name: ASSET_TYPE_MODEL, schema: AssetTypeSchema },
      { name: ASSET_MODEL_MODEL, schema: AssetModelSchema },
      { name: ASSET_MODEL, schema: AssetSchema },
      { name: QR_MAPPING_MODEL, schema: QrMappingSchema },
      {
        name: ASSET_TOPOLOGY_ASSET_LOCATION_MODEL,
        schema: AssetLocationSchema,
      },
      {
        name: ASSET_TOPOLOGY_WORKLOAD_MODEL,
        schema: AssetWorkloadSchema,
      },
      {
        name: ASSET_TOPOLOGY_GRAPH_RELATION_MODEL,
        schema: AssetGraphRelationSchema,
      },
    ]),
  ],
  controllers: [
    TopologyController,
    RackController,
    AssetReadController,
    AssetModelReadController,
    AssetWriteController,
    AssetPlacementController,
    NodeLifecycleOperationController,
    QrMappingController,
    LabelExportController,
    AssetGraphController,
  ],
  providers: [
    MongoTopologyStore,
    { provide: TOPOLOGY_STORE, useExisting: MongoTopologyStore },
    TopologyUseCases,
    MongoRackStore,
    { provide: RACK_STORE, useExisting: MongoRackStore },
    RackManagementUseCases,
    { provide: RACK_CLOCK, useValue: () => new Date() },
    { provide: RACK_ID_GENERATOR, useValue: randomUUID },
    RackQueryUseCase,
    MongoAssetStore,
    MongoQrMappingStore,
    { provide: QR_MAPPING_STORE, useExisting: MongoQrMappingStore },
    MongoAssetPlacementStore,
    MongoNodeLifecycleOperationStore,
    {
      provide: NODE_LIFECYCLE_OPERATION_PORT,
      useExisting: MongoNodeLifecycleOperationStore,
    },
    NodeLifecycleOrchestrator,
    AssetLifecycleCascadeExecutor,
    {
      provide: ASSET_LIFECYCLE_CASCADE_EXECUTOR_PORT,
      useExisting: AssetLifecycleCascadeExecutor,
    },
    { provide: ASSET_PLACEMENT_STORE, useExisting: MongoAssetPlacementStore },
    { provide: ASSET_STORE, useExisting: MongoAssetStore },
    { provide: ASSET_CATALOG_STORE, useExisting: MongoAssetStore },
    { provide: ASSET_CLOCK, useValue: () => new Date() },
    { provide: ASSET_ID_GENERATOR, useValue: randomUUID },
    RegisterAssetUseCase,
    RetireAssetUseCase,
    UnretireAssetUseCase,
    PurgeAssetUseCase,
    QrMappingUseCases,
    ExportAssetLabelsUseCase,
    LabelDocumentRenderer,
    { provide: LABEL_DOCUMENT_RENDERER, useExisting: LabelDocumentRenderer },
    UpdateAssetUseCase,
    ChangeAssetMaintenanceStateUseCase,
    AssetPlacementManagementUseCases,
    GetAssetUseCase,
    {
      provide: ASSET_TOPOLOGY_BATCH_QUERIES_PORT,
      useExisting: GetAssetUseCase,
    },
    {
      provide: ASSET_TOPOLOGY_ASSET_QUERIES_PORT,
      useExisting: GetAssetUseCase,
    },
    {
      provide: ASSET_TOPOLOGY_MAINTENANCE_COMMANDS_PORT,
      useExisting: ChangeAssetMaintenanceStateUseCase,
    },
    {
      provide: ASSET_TOPOLOGY_RACK_QUERIES_PORT,
      useExisting: RackQueryUseCase,
    },
    {
      provide: ASSET_TOPOLOGY_AGENT_PROJECTION_PORT,
      useExisting: MongoAssetStore,
    },
    ListAssetsUseCase,
    ListAssetModelsUseCase,
    MongoAssetGraphStore,
    { provide: ASSET_GRAPH_STORE, useExisting: MongoAssetGraphStore },
    { provide: ASSET_GRAPH_CLOCK, useValue: () => new Date() },
    { provide: ASSET_GRAPH_ID_GENERATOR, useValue: randomUUID },
    AssetGraphService,
    { provide: ASSET_GRAPH_QUERIES_PORT, useExisting: AssetGraphService },
  ],
  exports: [
    ASSET_TOPOLOGY_BATCH_QUERIES_PORT,
    ASSET_TOPOLOGY_MAINTENANCE_COMMANDS_PORT,
    ASSET_TOPOLOGY_ASSET_QUERIES_PORT,
    ASSET_TOPOLOGY_AGENT_PROJECTION_PORT,
    ASSET_LIFECYCLE_CASCADE_EXECUTOR_PORT,
    ASSET_GRAPH_QUERIES_PORT,
  ],
})
export class AssetTopologyModule {}

// Asset and Rack/Room-map query ports are available independently. The broad
// consumer contract remains unbound until all methods are implemented.

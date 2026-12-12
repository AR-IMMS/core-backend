import { NestFactory } from '@nestjs/core';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { DEFAULT_DATA_CENTER_ID } from '@modules/asset-topology';
import { MongoMigrationCommandModule } from './mongo-migration-command.module';

export interface SeedSreDemoSummary {
  readonly siteId: string;
  readonly roomId: string;
  readonly rackIds: readonly string[];
  readonly assetIds: readonly string[];
  readonly workloadIds: readonly string[];
  readonly relationIds: readonly string[];
}

export async function seedSreDemoTopology(
  connection: Connection,
): Promise<SeedSreDemoSummary> {
  const db = connection.db;
  if (!db) {
    throw new Error('MongoDB connection is not initialized.');
  }

  const now = new Date();
  const dataCenters = db.collection('asset_topology_data_centers');
  const sites = db.collection('asset_topology_sites');
  const rooms = db.collection('asset_topology_rooms');
  const racks = db.collection('asset_topology_racks');
  const rackLocations = db.collection('asset_topology_rack_locations');
  const assetTypes = db.collection('asset_topology_asset_types');
  const assets = db.collection('asset_topology_assets');
  const assetLocations = db.collection('asset_topology_asset_locations');
  const workloads = db.collection('asset_topology_workloads');
  const relations = db.collection('asset_topology_relations');

  await dataCenters.updateOne(
    { id: DEFAULT_DATA_CENTER_ID },
    {
      $setOnInsert: { id: DEFAULT_DATA_CENTER_ID, name: 'Default Data Center' },
    },
    { upsert: true },
  );

  for (const type of [
    { id: 'type-node', name: 'Node' },
    { id: 'type-pdu', name: 'PDU' },
    { id: 'type-cooling', name: 'Cooling' },
  ]) {
    await assetTypes.updateOne(
      { id: type.id },
      { $setOnInsert: type },
      { upsert: true },
    );
  }

  await sites.updateOne(
    { id: 'site-dc-main' },
    {
      $set: {
        name: 'DC Main',
        dataCenterId: DEFAULT_DATA_CENTER_ID,
      },
      $setOnInsert: {
        id: 'site-dc-main',
        auditSequence: 1,
        roomWriteRevision: 0,
      },
    },
    { upsert: true },
  );

  await rooms.updateOne(
    { id: 'room-hall-a' },
    {
      $set: {
        name: 'Hall A',
        siteId: 'site-dc-main',
        widthMm: 12000,
        depthMm: 8000,
        gridSnapMm: 1000,
        walkwayCells: [],
        status: 'ACTIVE',
      },
      $setOnInsert: {
        id: 'room-hall-a',
        layoutRevision: 0,
        auditSequence: 1,
      },
    },
    { upsert: true },
  );

  const demoRacks = [
    { id: 'rack-a1', name: 'Rack A1', column: 0, row: 0 },
    { id: 'rack-a2', name: 'Rack A2', column: 2, row: 0 },
  ] as const;

  for (const rack of demoRacks) {
    await racks.updateOne(
      { id: rack.id },
      {
        $set: { name: rack.name, uCapacity: 42, status: 'ACTIVE' },
        $setOnInsert: { id: rack.id, auditSequence: 1 },
      },
      { upsert: true },
    );
    await rackLocations.updateOne(
      { id: `loc-${rack.id}` },
      {
        $set: {
          rackId: rack.id,
          roomId: 'room-hall-a',
          column: rack.column,
          row: rack.row,
          rotation: 0,
        },
        $setOnInsert: { id: `loc-${rack.id}`, validFrom: now },
        $unset: { validTo: '' },
      },
      { upsert: true },
    );
  }

  // Only Node assets and the 1 simulated PDU are seeded in Slice 1 (no COOLING assets).
  const demoAssets = [
    {
      id: 'pdu-rack-a1',
      name: 'PDU Rack A1',
      assetTypeId: 'type-pdu',
      rackId: 'rack-a1',
      uPosition: 1,
      labels: { role: 'power-distribution', rack_id: 'rack-a1' },
    },
    {
      id: 'node-host-win01',
      name: 'DESKTOP-HHD59JA',
      assetTypeId: 'type-node',
      rackId: 'rack-a1',
      uPosition: 4,
      labels: {
        hostname: 'DESKTOP-HHD59JA',
        host_name: 'DESKTOP-HHD59JA',
        os_type: 'windows',
        role: 'compute-host',
      },
    },
    {
      id: 'node-sim-02',
      name: 'node-sim-02',
      assetTypeId: 'type-node',
      rackId: 'rack-a1',
      uPosition: 8,
      labels: {
        hostname: 'node-sim-02',
        host_name: 'node-sim-02',
        os_type: 'linux',
        role: 'worker-host',
      },
    },
    {
      id: 'node-sim-03',
      name: 'node-sim-03',
      assetTypeId: 'type-node',
      rackId: 'rack-a2',
      uPosition: 4,
      labels: {
        hostname: 'node-sim-03',
        host_name: 'node-sim-03',
        os_type: 'linux',
        role: 'cache-host',
      },
    },
  ] as const;

  for (const asset of demoAssets) {
    await assets.updateOne(
      { id: asset.id },
      {
        $set: {
          name: asset.name,
          assetTypeId: asset.assetTypeId,
          lifecycleState: 'ACTIVE',
          labels: asset.labels,
        },
        $setOnInsert: {
          id: asset.id,
          auditSequence: 1,
          agentBindingRevision: 0,
        },
      },
      { upsert: true },
    );
    await assetLocations.updateOne(
      { id: `loc-${asset.id}` },
      {
        $set: {
          assetId: asset.id,
          rackId: asset.rackId,
          uPosition: asset.uPosition,
        },
        $setOnInsert: { id: `loc-${asset.id}`, validFrom: now },
        $unset: { validTo: '' },
      },
      { upsert: true },
    );
  }

  const demoWorkloads = [
    {
      id: 'edge-gateway',
      name: 'edge-gateway',
      serviceName: 'edge-gateway',
      containerName: 'ar-imms-edge-gateway',
      hostAssetId: 'node-host-win01',
      status: 'ACTIVE',
      labels: { tier: 'gateway', app: 'edge-probe' },
    },
    {
      id: 'edge-worker',
      name: 'edge-worker',
      serviceName: 'edge-worker',
      containerName: 'ar-imms-edge-worker',
      hostAssetId: 'node-sim-02',
      status: 'ACTIVE',
      labels: { tier: 'worker', app: 'edge-probe' },
    },
    {
      id: 'edge-cache',
      name: 'edge-cache',
      serviceName: 'edge-cache',
      containerName: 'ar-imms-edge-cache',
      hostAssetId: 'node-sim-03',
      status: 'ACTIVE',
      labels: { tier: 'cache', app: 'edge-probe' },
    },
  ] as const;

  for (const workload of demoWorkloads) {
    await workloads.updateOne(
      { id: workload.id },
      {
        $set: {
          name: workload.name,
          serviceName: workload.serviceName,
          containerName: workload.containerName,
          hostAssetId: workload.hostAssetId,
          status: workload.status,
          labels: workload.labels,
        },
        $setOnInsert: { id: workload.id, auditSequence: 1 },
      },
      { upsert: true },
    );
  }

  const demoRelations = [
    {
      id: 'rel-demo-rack-a1-pdu',
      srcRef: 'rack:rack-a1',
      dstRef: 'asset:pdu-rack-a1',
      kind: 'powered_by',
      weight: 1.0,
    },
    {
      id: 'rel-demo-win01-pdu',
      srcRef: 'asset:node-host-win01',
      dstRef: 'asset:pdu-rack-a1',
      kind: 'powered_by',
      weight: 1.0,
    },
    {
      id: 'rel-demo-sim02-pdu',
      srcRef: 'asset:node-sim-02',
      dstRef: 'asset:pdu-rack-a1',
      kind: 'powered_by',
      weight: 1.0,
    },
    {
      id: 'rel-demo-gw-worker',
      srcRef: 'workload:edge-gateway',
      dstRef: 'workload:edge-worker',
      kind: 'depends_on',
      weight: 1.0,
    },
    {
      id: 'rel-demo-worker-cache',
      srcRef: 'workload:edge-worker',
      dstRef: 'workload:edge-cache',
      kind: 'depends_on',
      weight: 1.0,
    },
  ] as const;

  for (const relation of demoRelations) {
    await relations.updateOne(
      { srcRef: relation.srcRef, dstRef: relation.dstRef, kind: relation.kind },
      {
        $set: { weight: relation.weight },
        $setOnInsert: {
          id: relation.id,
          srcRef: relation.srcRef,
          dstRef: relation.dstRef,
          kind: relation.kind,
          createdAt: now,
          auditSequence: 1,
        },
      },
      { upsert: true },
    );
  }

  return {
    siteId: 'site-dc-main',
    roomId: 'room-hall-a',
    rackIds: demoRacks.map((r) => r.id),
    assetIds: demoAssets.map((a) => a.id),
    workloadIds: demoWorkloads.map((w) => w.id),
    relationIds: demoRelations.map((r) => r.id),
  };
}

async function run(): Promise<void> {
  const app = await NestFactory.createApplicationContext(
    MongoMigrationCommandModule,
    { logger: ['error', 'warn'] },
  );
  try {
    const connection = app.get<Connection>(getConnectionToken());
    const summary = await seedSreDemoTopology(connection);
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  run().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}

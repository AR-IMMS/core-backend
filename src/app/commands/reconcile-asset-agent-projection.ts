import { NestFactory } from '@nestjs/core';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { MongoMigrationCommandModule } from './mongo-migration-command.module';

export interface ReconcileSummary {
  readonly apply: boolean;
  readonly updatedAssets: number;
  readonly clearedOrphanedAssets: number;
  readonly skippedMissingAssets: number;
  readonly skippedLegacyBindings: number;
}

interface RawBindingDoc {
  bindingId?: unknown;
  nodeId?: unknown;
  installationId?: unknown;
  fleetBindingId?: unknown;
  source?: unknown;
}

interface RawAssetDoc {
  id?: unknown;
  agentId?: unknown;
  agentBindingGeneration?: unknown;
}

/** Reconcile Asset.agentId projection against active Fleet bindings. */
export async function reconcileAssetAgentProjection(
  connection: Connection,
  options: { readonly apply: boolean },
): Promise<ReconcileSummary> {
  const db = connection.db;
  if (!db) {
    throw new Error('MongoDB connection is not initialized');
  }
  const assets = db.collection<RawAssetDoc>('asset_topology_assets');
  const bindings = db.collection<RawBindingDoc>(
    'agent_management_fleet_bindings',
  );

  const activeBindings = await bindings.find({ status: 'active' }).toArray();

  const expectedByNodeId = new Map<
    string,
    { readonly agentId: string; readonly generation: string }
  >();
  let skippedLegacyBindings = 0;

  for (const binding of activeBindings) {
    if (binding.source === 'legacy') {
      skippedLegacyBindings += 1;
      continue;
    }
    if (
      typeof binding.nodeId !== 'string' ||
      typeof binding.installationId !== 'string' ||
      typeof binding.fleetBindingId !== 'string'
    ) {
      skippedLegacyBindings += 1;
      continue;
    }
    expectedByNodeId.set(binding.nodeId, {
      agentId: binding.installationId,
      generation: binding.fleetBindingId,
    });
  }

  let updatedAssets = 0;
  let clearedOrphanedAssets = 0;
  let skippedMissingAssets = 0;

  for (const [nodeId, expected] of expectedByNodeId.entries()) {
    const asset = await assets.findOne({ id: nodeId });
    if (!asset) {
      skippedMissingAssets += 1;
      continue;
    }
    if (
      asset.agentId === expected.agentId &&
      asset.agentBindingGeneration === expected.generation
    ) {
      continue;
    }
    updatedAssets += 1;
    if (options.apply) {
      const session = await connection.startSession();
      try {
        await session.withTransaction(async () => {
          await assets.updateOne(
            { id: nodeId },
            {
              $set: {
                agentId: expected.agentId,
                agentBindingGeneration: expected.generation,
              },
              $inc: { agentBindingRevision: 1 },
            },
            { session },
          );
        });
      } finally {
        await session.endSession();
      }
    }
  }

  const projectedAssets = await assets
    .find({ agentId: { $type: 'string' } })
    .toArray();

  for (const asset of projectedAssets) {
    if (typeof asset.id !== 'string') continue;
    if (expectedByNodeId.has(asset.id)) continue;
    clearedOrphanedAssets += 1;
    if (options.apply) {
      const session = await connection.startSession();
      try {
        await session.withTransaction(async () => {
          await assets.updateOne(
            {
              id: asset.id,
              agentId: asset.agentId,
              ...(typeof asset.agentBindingGeneration === 'string'
                ? { agentBindingGeneration: asset.agentBindingGeneration }
                : {}),
            },
            {
              $unset: { agentId: 1, agentBindingGeneration: 1 },
              $inc: { agentBindingRevision: 1 },
            },
            { session },
          );
        });
      } finally {
        await session.endSession();
      }
    }
  }

  return {
    apply: options.apply,
    updatedAssets,
    clearedOrphanedAssets,
    skippedMissingAssets,
    skippedLegacyBindings,
  };
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const app = await NestFactory.createApplicationContext(
    MongoMigrationCommandModule,
    { logger: ['error', 'warn'] },
  );
  try {
    const connection = app.get<Connection>(getConnectionToken());
    const summary = await reconcileAssetAgentProjection(connection, { apply });
    process.stdout.write(`${JSON.stringify(summary)}\n`);
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    const message =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`Reconciliation failed:\n${message}\n`);
    process.exitCode = 1;
  });
}

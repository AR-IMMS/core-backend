import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import type {
  BindingQuery,
  FleetBindingReadPort,
  Page,
} from '../../application/queries/fleet-read.port';
import type { AgentBinding } from '../../application/binding/binding.types';
import { parseBinding } from './mongo-fleet-binding-projection.store';

/** Read-only projection queries with bounded pagination and exact-generation joins. */
@Injectable()
export class MongoFleetBindingReadStore implements FleetBindingReadPort {
  constructor(@InjectConnection() private readonly connection: Connection) {}
  private collection() {
    if (!this.connection.db) throw new Error('MongoDB unavailable');
    return this.connection.db.collection('agent_management_fleet_bindings');
  }
  async get(bindingId: string): Promise<AgentBinding | null> {
    const document = await this.collection().findOne({ bindingId });
    return document ? parseBinding(document) : null;
  }
  async list(query: BindingQuery): Promise<Page<AgentBinding>> {
    const documents = await this.collection()
      .find({
        ...(query.cursor ? { bindingId: { $gt: query.cursor } } : {}),
        ...(query.nodeId ? { nodeId: query.nodeId } : {}),
        ...(query.installationId
          ? { installationId: query.installationId }
          : {}),
        ...(query.status ? { status: query.status } : {}),
      })
      .sort({ bindingId: 1 })
      .limit(query.limit + 1)
      .toArray();
    const items = documents.slice(0, query.limit).map(parseBinding);
    return {
      items,
      nextCursor:
        documents.length > query.limit
          ? (items.at(-1)?.bindingId ?? null)
          : null,
    };
  }
  async byGenerations(
    ids: readonly string[],
  ): Promise<readonly AgentBinding[]> {
    if (ids.length === 0) return [];
    return (
      await this.collection()
        .find({ fleetBindingId: { $in: [...ids] } })
        .toArray()
    ).map(parseBinding);
  }
}

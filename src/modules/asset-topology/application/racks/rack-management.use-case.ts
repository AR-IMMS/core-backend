import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  AUDIT_FACT_EVENT_TYPE,
  AUDIT_FACT_EVENT_VERSION_V2,
  OUTBOX_WRITER_PORT,
  UNIT_OF_WORK_PORT,
  type AuditFactV2,
  type OutboxWriterPort,
  type UnitOfWorkPort,
} from '@platform/events';
import {
  RoomLayoutRevisionConflictError,
  type TopologyActor,
} from '../topology/topology-use-cases';
import type { TopologyStorePort } from '../topology/topology-store.port';
import { TOPOLOGY_STORE } from '../topology/topology-store.token';
import { Rack } from '../../domain/topology/rack';
import { RackLocation } from '../../domain/topology/rack-location';
import type { RackRotation } from '../../domain/topology/rack-map-placement';
import { RACK_STORE } from './rack-store.token';
import type { RackStorePort } from './rack-store.port';
import { RACK_CLOCK, RACK_ID_GENERATOR } from './rack-runtime.token';
import { DomainError } from '../../domain/shared/domain-error';
import type { AssetPlacementStorePort } from '../placements/asset-placement-store.port';
import { ASSET_PLACEMENT_STORE } from '../placements/asset-placement-store.token';
import type { QrMappingStorePort } from '../qr/qr-mapping-store.port';
import { QR_MAPPING_STORE } from '../qr/qr-mapping-store.token';

export interface CreateRackInput {
  readonly roomId: string;
  readonly column: number;
  readonly row: number;
  readonly rotation: RackRotation;
  readonly uCapacity: number;
  readonly name: string;
  readonly expectedLayoutRevision: number;
}

export interface UpdateRackInput {
  readonly name?: string;
  readonly uCapacity?: number;
}

export interface MoveRackInput {
  readonly roomId: string;
  readonly column: number;
  readonly row: number;
  readonly rotation: RackRotation;
  readonly expectedLayoutRevision: number;
  readonly expectedSourceLayoutRevision?: number;
}

export interface UnplaceRackInput {
  readonly expectedLayoutRevision?: number;
}

export interface RackLayoutMutationResult<T> {
  readonly value: T;
  readonly layoutRevisions: readonly {
    readonly roomId: string;
    readonly revision: number;
  }[];
}

export class RackResourceNotFoundError extends Error {
  constructor(resource: 'Rack' | 'Room') {
    super(`${resource} was not found`);
    this.name = 'RackResourceNotFoundError';
  }
}

/** Rack management and atomic Room-map placement operations. */
@Injectable()
export class RackManagementUseCases {
  constructor(
    @Inject(RACK_STORE) private readonly racks: RackStorePort,
    @Inject(TOPOLOGY_STORE) private readonly topology: TopologyStorePort,
    @Inject(UNIT_OF_WORK_PORT) private readonly unitOfWork: UnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT) private readonly outbox: OutboxWriterPort,
    @Inject(ASSET_PLACEMENT_STORE)
    private readonly assetPlacements: AssetPlacementStorePort,
    @Inject(RACK_CLOCK) private readonly now: () => Date = () => new Date(),
    @Inject(RACK_ID_GENERATOR)
    private readonly generateId: () => string = randomUUID,
    @Optional()
    @Inject(QR_MAPPING_STORE)
    private readonly qrMappings?: QrMappingStorePort,
  ) {}

  async create(
    input: CreateRackInput,
    actor: TopologyActor,
  ): Promise<RackLayoutMutationResult<Rack>> {
    return this.unitOfWork.run(async (context) => {
      const room = await this.topology.getRoom(input.roomId, context);
      if (!room) throw new RackResourceNotFoundError('Room');
      if (room.status === 'RETIRED') {
        throw new DomainError('ROOM_RETIRED', 'Retired Room cannot hold Racks');
      }
      const advancedRoom = await this.topology.advanceRoomLayoutRevision(
        room.id,
        input.expectedLayoutRevision,
        context,
      );
      if (!advancedRoom) throw new RoomLayoutRevisionConflictError();
      const rack = Rack.create({
        id: this.generateId(),
        name: input.name,
        uCapacity: input.uCapacity,
      });
      const locations = await this.racks.listActiveLocationsInRoom(
        room.id,
        context,
      );
      const location = RackLocation.start(
        {
          rackId: rack.id,
          roomId: room.id,
          column: input.column,
          row: input.row,
          rotation: input.rotation,
          locatedAt: this.now(),
        },
        room.roomMap,
        locations.map((item) => item.placement),
      );
      const sequence = await this.racks.saveRack(rack, context);
      await this.racks.saveLocation(location, context);
      await this.appendFact(
        {
          actor,
          action: 'asset_topology.rack.created',
          rack,
          sequence,
          changes: [
            { field: 'name', after: rack.name },
            { field: 'u_capacity', after: rack.uCapacity },
            { field: 'room_id', after: room.id },
            { field: 'column', after: input.column },
            { field: 'row', after: input.row },
            { field: 'rotation', after: input.rotation },
          ],
        },
        context,
      );
      return {
        value: rack,
        layoutRevisions: [
          { roomId: room.id, revision: advancedRoom.layoutRevision },
        ],
      };
    });
  }

  async update(
    rackId: string,
    input: UpdateRackInput,
    actor: TopologyActor,
  ): Promise<Rack> {
    return this.unitOfWork.run(async (context) => {
      const current = await this.racks.getRack(rackId, context);
      if (!current) throw new RackResourceNotFoundError('Rack');
      const updated = current.update(input);
      const changes: AuditFactV2['payload']['changes'] = [
        ...(current.name === updated.name
          ? []
          : [
              {
                field: 'name',
                before: current.name,
                after: updated.name,
              },
            ]),
        ...(current.uCapacity === updated.uCapacity
          ? []
          : [
              {
                field: 'u_capacity',
                before: current.uCapacity,
                after: updated.uCapacity,
              },
            ]),
      ];
      if (changes.length === 0) return current;
      const sequence = await this.racks.saveRack(updated, context);
      await this.appendFact(
        {
          actor,
          action: 'asset_topology.rack.updated',
          rack: updated,
          sequence,
          changes,
        },
        context,
      );
      return updated;
    });
  }

  async retire(rackId: string, actor: TopologyActor): Promise<void> {
    await this.unitOfWork.run(async (context) => {
      const current = await this.racks.getRack(rackId, context);
      if (!current) throw new RackResourceNotFoundError('Rack');
      if (current.status === 'RETIRED') return;
      if (await this.racks.getActiveLocation(rackId, context)) {
        throw new DomainError(
          'RACK_MUST_BE_UNPLACED',
          'Rack must be unplaced before retirement',
        );
      }
      if (
        (await this.assetPlacements.listActiveAssetIdsByRack(rackId, context))
          .length
      ) {
        throw new DomainError(
          'RACK_HAS_PLACED_ASSETS',
          'Rack cannot be retired while it contains placed Assets',
        );
      }

      const retired = current.retire();
      const sequence = await this.racks.saveRack(retired, context);
      await this.appendFact(
        {
          actor,
          action: 'asset_topology.rack.retired',
          rack: retired,
          sequence,
          changes: [{ field: 'status', before: 'ACTIVE', after: 'RETIRED' }],
        },
        context,
      );
    });
  }

  async unretire(rackId: string, actor: TopologyActor): Promise<void> {
    await this.unitOfWork.run(async (context) => {
      const current = await this.racks.getRack(rackId, context);
      if (!current) throw new RackResourceNotFoundError('Rack');
      if (current.status === 'ACTIVE') return;
      if (await this.racks.getActiveLocation(rackId, context)) {
        throw new DomainError(
          'RACK_MUST_BE_UNPLACED',
          'Rack must remain unplaced when restored',
        );
      }
      if (
        (await this.assetPlacements.listActiveAssetIdsByRack(rackId, context))
          .length
      ) {
        throw new DomainError(
          'RACK_HAS_PLACED_ASSETS',
          'Rack cannot be restored while it contains placed Assets',
        );
      }

      const restored = current.unretire();
      const sequence = await this.racks.saveRack(restored, context);
      await this.appendFact(
        {
          actor,
          action: 'asset_topology.rack.unretired',
          rack: restored,
          sequence,
          changes: [{ field: 'status', before: 'RETIRED', after: 'ACTIVE' }],
        },
        context,
      );
    });
  }

  async purge(rackId: string, actor: TopologyActor): Promise<void> {
    await this.unitOfWork.run(async (context) => {
      const current = await this.racks.getRack(rackId, context);
      if (!current) throw new RackResourceNotFoundError('Rack');
      if (await this.racks.getActiveLocation(rackId, context)) {
        throw new DomainError(
          'RACK_MUST_BE_UNPLACED',
          'Rack must be unplaced before purge',
        );
      }
      if (
        (await this.assetPlacements.listActiveAssetIdsByRack(rackId, context))
          .length
      ) {
        throw new DomainError(
          'RACK_HAS_PLACED_ASSETS',
          'Rack cannot be purged while it contains placed Assets',
        );
      }
      if (await this.qrMappings?.getActiveForTarget('rack', rackId, context)) {
        throw new DomainError(
          'RACK_HAS_ACTIVE_QR',
          'Rack active QR mapping must be deactivated before purge',
        );
      }
      const sequence = await this.racks.purgeRack(rackId, context);
      if (sequence === null) throw new RackResourceNotFoundError('Rack');
      await this.appendFact(
        {
          actor,
          action: 'asset_topology.rack.purged',
          rack: current,
          sequence,
          changes: [{ field: 'deleted', after: true }],
        },
        context,
      );
    });
  }

  async move(
    rackId: string,
    input: MoveRackInput,
    actor: TopologyActor,
  ): Promise<RackLayoutMutationResult<RackLocation>> {
    return this.unitOfWork.run(async (context) => {
      const rack = await this.racks.getRack(rackId, context);
      if (!rack) throw new RackResourceNotFoundError('Rack');
      rack.assertActive();
      const current = await this.racks.getActiveLocation(rack.id, context);
      const room = await this.topology.getRoom(input.roomId, context);
      if (!room) throw new RackResourceNotFoundError('Room');
      if (room.status === 'RETIRED') {
        throw new DomainError('ROOM_RETIRED', 'Retired Room cannot hold Racks');
      }
      if (
        current &&
        current.roomId === input.roomId &&
        current.placement.column === input.column &&
        current.placement.row === input.row &&
        current.placement.rotation === input.rotation
      ) {
        if (room.layoutRevision !== input.expectedLayoutRevision)
          throw new RoomLayoutRevisionConflictError();
        return {
          value: current,
          layoutRevisions: [{ roomId: room.id, revision: room.layoutRevision }],
        };
      }
      const sourceRoom = current
        ? current.roomId === room.id
          ? room
          : await this.topology.getRoom(current.roomId, context)
        : null;
      if (current && !sourceRoom) throw new RackResourceNotFoundError('Room');
      if (
        current &&
        current.roomId !== room.id &&
        input.expectedSourceLayoutRevision === undefined
      )
        throw new DomainError(
          'ROOM_LAYOUT_REVISION_REQUIRED',
          'Expected source Room layout revision is required for cross-Room moves',
        );
      const revisionsToAdvance =
        !current || current.roomId === room.id
          ? [{ id: room.id, expected: input.expectedLayoutRevision }]
          : [
              {
                id: sourceRoom!.id,
                expected: input.expectedSourceLayoutRevision!,
              },
              { id: room.id, expected: input.expectedLayoutRevision },
            ].sort((left, right) => left.id.localeCompare(right.id));
      const advancedRooms: { roomId: string; revision: number }[] = [];
      for (const revision of revisionsToAdvance) {
        const advanced = await this.topology.advanceRoomLayoutRevision(
          revision.id,
          revision.expected,
          context,
        );
        if (!advanced) throw new RoomLayoutRevisionConflictError();
        advancedRooms.push({
          roomId: advanced.id,
          revision: advanced.layoutRevision,
        });
      }
      const otherLocations = (
        await this.racks.listActiveLocationsInRoom(room.id, context)
      ).filter((item) => item.rackId !== rack.id);
      const locatedAt = this.now();
      const destination = {
        rackId: rack.id,
        roomId: room.id,
        column: input.column,
        row: input.row,
        rotation: input.rotation,
        locatedAt,
      };
      const nextLocation = current
        ? current.relocate(
            destination,
            room.roomMap,
            otherLocations.map((item) => item.placement),
          ).activeLocation
        : RackLocation.start(
            destination,
            room.roomMap,
            otherLocations.map((item) => item.placement),
          );
      if (current)
        await this.racks.closeActiveLocation(rack.id, locatedAt, context);
      await this.racks.saveLocation(nextLocation, context);
      const sequence = await this.racks.saveRack(rack, context);
      await this.appendFact(
        {
          actor,
          action: 'asset_topology.rack.location_changed',
          rack,
          sequence,
          changes: [
            {
              field: 'room_id',
              ...(current ? { before: current.roomId } : {}),
              after: room.id,
            },
            {
              field: 'column',
              ...(current ? { before: current.placement.column } : {}),
              after: input.column,
            },
            {
              field: 'row',
              ...(current ? { before: current.placement.row } : {}),
              after: input.row,
            },
            {
              field: 'rotation',
              ...(current ? { before: current.placement.rotation } : {}),
              after: input.rotation,
            },
          ],
        },
        context,
      );
      return { value: nextLocation, layoutRevisions: advancedRooms };
    });
  }

  async unplace(
    rackId: string,
    input: UnplaceRackInput,
    actor: TopologyActor,
  ): Promise<RackLayoutMutationResult<Rack>> {
    return this.unitOfWork.run(async (context) => {
      const rack = await this.racks.getRack(rackId, context);
      if (!rack) throw new RackResourceNotFoundError('Rack');
      const current = await this.racks.getActiveLocation(rack.id, context);
      if (!current) return { value: rack, layoutRevisions: [] };

      if (input.expectedLayoutRevision === undefined) {
        throw new DomainError(
          'ROOM_LAYOUT_REVISION_REQUIRED',
          'Expected Room layout revision is required to unplace a Rack',
        );
      }

      const room = await this.topology.getRoom(current.roomId, context);
      if (!room) throw new RackResourceNotFoundError('Room');
      const advancedRoom = await this.topology.advanceRoomLayoutRevision(
        room.id,
        input.expectedLayoutRevision,
        context,
      );
      if (!advancedRoom) throw new RoomLayoutRevisionConflictError();

      const unplacedAt = this.now();
      await this.racks.closeActiveLocation(rack.id, unplacedAt, context);
      const sequence = await this.racks.saveRack(rack, context);
      await this.appendFact(
        {
          actor,
          action: 'asset_topology.rack.unplaced',
          rack,
          sequence,
          changes: [
            { field: 'room_id', before: current.roomId, after: null },
            {
              field: 'column',
              before: current.placement.column,
              after: null,
            },
            { field: 'row', before: current.placement.row, after: null },
            {
              field: 'rotation',
              before: current.placement.rotation,
              after: null,
            },
          ],
        },
        context,
      );
      return {
        value: rack,
        layoutRevisions: [
          { roomId: room.id, revision: advancedRoom.layoutRevision },
        ],
      };
    });
  }

  private async appendFact(
    input: {
      actor: TopologyActor;
      action: string;
      rack: Rack;
      sequence: number;
      changes: AuditFactV2['payload']['changes'];
    },
    context: Parameters<OutboxWriterPort['append']>[1],
  ): Promise<void> {
    const occurredAt = this.now();
    await this.outbox.append(
      {
        event_id: this.generateId(),
        event_type: AUDIT_FACT_EVENT_TYPE,
        event_version: AUDIT_FACT_EVENT_VERSION_V2,
        producer: 'asset-topology',
        occurred_at: occurredAt.toISOString(),
        resource: {
          type: 'asset-topology.rack',
          id: input.rack.id,
          sequence: input.sequence,
        },
        payload: {
          actor: input.actor,
          action: input.action,
          changes: input.changes,
        },
        context: input.actor.context ?? {},
      },
      context,
    );
  }
}

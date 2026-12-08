import type { UnitOfWorkContext } from '@platform/events';
import type { DataCenterReference } from '../../domain/topology/data-center';
import type { Room, RoomStatus } from '../../domain/topology/room';
import type { Site } from '../../domain/topology/site';

/** Persistence boundary for Asset & Topology-owned location records. */
export interface TopologyStorePort {
  getDataCenter(id: string): Promise<DataCenterReference | null>;
  listSites(dataCenterId: string, search?: string): Promise<readonly Site[]>;
  getSite(id: string): Promise<Site | null>;
  /** Writes the Site aggregate to serialize Room creation against Site purge. */
  reserveRoomCreation(
    siteId: string,
    context: UnitOfWorkContext,
  ): Promise<boolean>;
  hasRoomsForSite(siteId: string, context: UnitOfWorkContext): Promise<boolean>;
  purgeSite(siteId: string, context: UnitOfWorkContext): Promise<number | null>;
  /** Saves the Site and increments its Audit sequence in the active transaction. */
  saveSite(site: Site, context: UnitOfWorkContext): Promise<number>;
  /** Lists Rooms by status; defaults to active Rooms. */
  listRooms(
    siteId: string,
    search?: string,
    status?: RoomStatus,
  ): Promise<readonly Room[]>;
  /** Retrieves active or retired Rooms so historical references remain resolvable. */
  getRoom(id: string, context?: UnitOfWorkContext): Promise<Room | null>;
  purgeRoom(
    id: string,
    expectedLayoutRevision: number,
    context: UnitOfWorkContext,
  ): Promise<number | null>;
  /**
   * Atomically advances a Room layout revision when the expected value matches.
   * Returns null if the Room is missing or has already changed.
   */
  advanceRoomLayoutRevision(
    id: string,
    expectedRevision: number,
    context: UnitOfWorkContext,
  ): Promise<Room | null>;
  /** Saves the Room and increments its Audit sequence in the active transaction. */
  saveRoom(room: Room, context: UnitOfWorkContext): Promise<number>;
  /** Atomically retires a Room if its layout revision is still current. */
  retireRoom(
    id: string,
    expectedRevision: number,
    context: UnitOfWorkContext,
  ): Promise<number | null>;
  /** Atomically restores a retired Room if its layout revision is unchanged. */
  unretireRoom(
    id: string,
    expectedRevision: number,
    context: UnitOfWorkContext,
  ): Promise<number | null>;
}

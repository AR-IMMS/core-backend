import type { UnitOfWorkContext } from '@platform/events';
import type { Rack } from '../../domain/topology/rack';
import type { RackLocation } from '../../domain/topology/rack-location';

/** Persistence boundary for Rack identity and time-bounded Room locations. */
export interface RackStorePort {
  getRack(id: string, context?: UnitOfWorkContext): Promise<Rack | null>;
  listRacks(
    search?: string,
    status?: 'ACTIVE' | 'RETIRED',
  ): Promise<readonly Rack[]>;
  listActiveLocationsInRoom(
    roomId: string,
    context?: UnitOfWorkContext,
  ): Promise<readonly RackLocation[]>;
  listLocationHistory(rackId: string): Promise<readonly RackLocation[]>;
  getActiveLocation(
    rackId: string,
    context?: UnitOfWorkContext,
  ): Promise<RackLocation | null>;
  /** Serializes Asset placement writes against Rack purge and retirement. */
  reservePlacement(
    rackId: string,
    context: UnitOfWorkContext,
  ): Promise<boolean>;
  saveRack(rack: Rack, context: UnitOfWorkContext): Promise<number>;
  purgeRack(rackId: string, context: UnitOfWorkContext): Promise<number | null>;
  closeActiveLocation(
    rackId: string,
    validTo: Date,
    context: UnitOfWorkContext,
  ): Promise<void>;
  saveLocation(
    location: RackLocation,
    context: UnitOfWorkContext,
  ): Promise<void>;
}

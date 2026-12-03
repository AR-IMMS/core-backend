import {
  BadGatewayException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  FleetConflictError,
  FleetNotFoundError,
  FleetProtocolError,
  FleetUnavailableError,
} from '../../application/ports/fleet/fleet-errors';
export function mapFleetApiError(error: unknown): never {
  if (error instanceof FleetNotFoundError) throw new NotFoundException();
  if (error instanceof FleetConflictError)
    throw new ConflictException({ code: error.code });
  if (error instanceof FleetProtocolError)
    throw new BadGatewayException({ code: 'FLEET_INVALID_RESPONSE' });
  if (error instanceof FleetUnavailableError)
    throw new ServiceUnavailableException({ code: 'FLEET_UNAVAILABLE' });
  throw error;
}
export async function fleetResponse<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    return mapFleetApiError(error);
  }
}

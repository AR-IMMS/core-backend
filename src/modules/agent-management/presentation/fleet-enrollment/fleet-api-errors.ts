import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  NotImplementedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  FleetBranchDeferredError,
  FleetConflictError,
  FleetInvalidRequestError,
  FleetNotFoundError,
  FleetPermissionDeniedError,
  FleetProtocolError,
  FleetUnavailableError,
} from '../../application/ports/fleet/fleet-errors';

export function mapFleetApiError(error: unknown): never {
  if (error instanceof FleetNotFoundError) throw new NotFoundException();
  if (error instanceof FleetBranchDeferredError) {
    throw new NotImplementedException({
      code: error.code,
      message: error.detail,
      branchTag: error.branchTag,
      ...(error.fallback ? { fallback: error.fallback } : {}),
    });
  }
  if (error instanceof FleetConflictError) {
    throw new ConflictException({
      code: error.code,
      ...(error.detail ? { message: error.detail } : {}),
      ...(error.branchTag ? { branchTag: error.branchTag } : {}),
      ...(error.fallback ? { fallback: error.fallback } : {}),
    });
  }
  if (error instanceof FleetInvalidRequestError) {
    throw new BadRequestException({
      code: error.code,
      message: error.detail,
    });
  }
  if (error instanceof FleetPermissionDeniedError) {
    throw new ForbiddenException({
      code: error.code,
      message: error.detail,
    });
  }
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

export class FleetUnavailableError extends Error {
  constructor(readonly outcomeUnknown: boolean) {
    super('Fleet service is temporarily unavailable');
    this.name = 'FleetUnavailableError';
  }
}

export class FleetConflictError extends Error {
  constructor(
    readonly code: string,
    readonly detail?: string,
    readonly branchTag?: string,
    readonly fallback?: string,
    readonly metadata?: Readonly<Record<string, string>>,
  ) {
    super(detail || 'Fleet rejected the operation due to a conflict');
    this.name = 'FleetConflictError';
  }
}

export class FleetBranchDeferredError extends Error {
  constructor(
    readonly code: string,
    readonly detail: string,
    readonly branchTag: string,
    readonly fallback?: string,
  ) {
    super(detail || 'Requested capability is not implemented on this trunk');
    this.name = 'FleetBranchDeferredError';
  }
}

export class FleetInvalidRequestError extends Error {
  constructor(
    readonly code: string,
    readonly detail: string,
  ) {
    super(detail || 'Fleet request is invalid');
    this.name = 'FleetInvalidRequestError';
  }
}

export class FleetPermissionDeniedError extends Error {
  constructor(
    readonly code: string,
    readonly detail: string,
  ) {
    super(detail || 'Fleet permission denied');
    this.name = 'FleetPermissionDeniedError';
  }
}

export class FleetNotFoundError extends Error {
  constructor() {
    super('Fleet resource was not found');
    this.name = 'FleetNotFoundError';
  }
}

export class FleetProtocolError extends Error {
  constructor() {
    super('Fleet returned an invalid response');
    this.name = 'FleetProtocolError';
  }
}

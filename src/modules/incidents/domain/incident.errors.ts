export class IncidentNotFoundError extends Error {
  constructor(id: string) {
    super(`Incident "${id}" was not found`);
    this.name = 'IncidentNotFoundError';
  }
}

export class IncidentStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IncidentStateConflictError';
  }
}

export class IncidentIdempotencyConflictError extends Error {
  constructor(key: string) {
    super(`Idempotency-Key "${key}" was reused with a different payload`);
    this.name = 'IncidentIdempotencyConflictError';
  }
}

export class IncidentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IncidentValidationError';
  }
}

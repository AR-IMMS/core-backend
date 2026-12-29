export class MaintenanceNotFoundError extends Error {
  constructor(activityId: string) {
    super(`Maintenance Activity '${activityId}' was not found`);
    this.name = 'MaintenanceNotFoundError';
  }
}

export class MaintenanceStepNotFoundError extends Error {
  constructor(activityId: string, stepId: string) {
    super(
      `Step '${stepId}' was not found on Maintenance Activity '${activityId}'`,
    );
    this.name = 'MaintenanceStepNotFoundError';
  }
}

export class MaintenanceStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MaintenanceStateConflictError';
  }
}

export class MaintenanceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MaintenanceValidationError';
  }
}

export class MaintenanceIdempotencyConflictError extends Error {
  constructor(key: string) {
    super(
      `Idempotency-Key '${key}' was already used with a different operation or payload`,
    );
    this.name = 'MaintenanceIdempotencyConflictError';
  }
}

export class MaintenanceTicketNotFoundError extends Error {
  constructor(ticketId: number) {
    super(`Source Ticket '${ticketId}' was not found`);
    this.name = 'MaintenanceTicketNotFoundError';
  }
}

export class MaintenanceTicketAccessDeniedError extends Error {
  constructor(ticketId: number) {
    super(`Caller is not authorized to access source Ticket '${ticketId}'`);
    this.name = 'MaintenanceTicketAccessDeniedError';
  }
}

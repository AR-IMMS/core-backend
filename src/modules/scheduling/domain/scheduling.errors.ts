import type { GuardrailFinding, OverrideEligibility } from './scheduling.types';

export class SchedulingValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SchedulingValidationError';
  }
}

export class SchedulingNotFoundError extends Error {
  constructor(entity: string, id: string) {
    super(`${entity} "${id}" was not found`);
    this.name = 'SchedulingNotFoundError';
  }
}

export class SchedulingStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SchedulingStateConflictError';
  }
}

export class SchedulingIdempotencyConflictError extends Error {
  constructor(key: string) {
    super(`Idempotency-Key "${key}" was reused with a different payload`);
    this.name = 'SchedulingIdempotencyConflictError';
  }
}

export class SchedulingGuardrailBlockedError extends Error {
  constructor(
    message: string,
    readonly overrideEligibility: OverrideEligibility,
    readonly conflicts: readonly GuardrailFinding[],
  ) {
    super(message);
    this.name = 'SchedulingGuardrailBlockedError';
  }
}

export class SchedulingOverrideForbiddenError extends Error {
  constructor(
    message = 'Explicit guardrail override requires scheduling:override permission',
  ) {
    super(message);
    this.name = 'SchedulingOverrideForbiddenError';
  }
}

export class SchedulingDependencyUnavailableError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SchedulingDependencyUnavailableError';
  }
}

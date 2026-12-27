import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { serializeGuardrailFinding } from '../application/scheduling-serializer';
import {
  SchedulingDependencyUnavailableError,
  SchedulingGuardrailBlockedError,
  SchedulingIdempotencyConflictError,
  SchedulingNotFoundError,
  SchedulingOverrideForbiddenError,
  SchedulingStateConflictError,
  SchedulingValidationError,
} from '../domain/scheduling.errors';

export function mapSchedulingDomainError(error: unknown): Error {
  if (error instanceof SchedulingValidationError) {
    return new BadRequestException({
      code: 'VALIDATION_ERROR',
      message: error.message,
    });
  }
  if (error instanceof SchedulingNotFoundError) {
    return new NotFoundException({
      code: 'RESOURCE_NOT_FOUND',
      message: error.message,
    });
  }
  if (error instanceof SchedulingOverrideForbiddenError) {
    return new ForbiddenException({
      code: 'FORBIDDEN',
      message: error.message,
    });
  }
  if (error instanceof SchedulingGuardrailBlockedError) {
    return new ConflictException({
      code: 'SCHEDULING_GUARDRAIL_BLOCKED',
      message: error.message,
      override_eligibility: error.overrideEligibility,
      conflicts: error.conflicts.map(serializeGuardrailFinding),
    });
  }
  if (error instanceof SchedulingIdempotencyConflictError) {
    return new ConflictException({
      code: 'IDEMPOTENCY_CONFLICT',
      message: error.message,
    });
  }
  if (error instanceof SchedulingStateConflictError) {
    return new ConflictException({
      code: 'STATE_CONFLICT',
      message: error.message,
    });
  }
  if (error instanceof SchedulingDependencyUnavailableError) {
    return new ServiceUnavailableException({
      code: error.code,
      message: error.message,
    });
  }
  return error instanceof Error ? error : new Error(String(error));
}

export function encodeCursor(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): string {
  return Buffer.from(cursor, 'base64url').toString('utf8');
}

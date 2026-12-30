import { HttpException, HttpStatus } from '@nestjs/common';
import { ZodValidationException } from 'nestjs-zod';
import { ZodError } from 'zod/v4';

import {
  mapZodIssues,
  type ValidationFieldError,
} from './validation-error.mapper';

export interface ProblemDetailsResponse {
  type: 'about:blank';
  title: string;
  status: number;
  detail: string;
  instance: string;
  code: string;
  request_id: string;
  branchTag?: string;
  fallback?: string;
  existing_invitation_id?: string;
  expires_at?: string;
  override_eligibility?: string;
  conflicts?: readonly Record<string, unknown>[];
  grafana_url?: string;
  errors?: ValidationFieldError[];
}

interface HttpErrorPresentation {
  code: string;
  title: string;
  detail: string;
}

const INTERNAL_SERVER_ERROR_THRESHOLD = Number(
  HttpStatus.INTERNAL_SERVER_ERROR,
);

const HTTP_ERROR_PRESENTATIONS = new Map<number, HttpErrorPresentation>([
  [
    HttpStatus.BAD_REQUEST,
    {
      code: 'BAD_REQUEST',
      title: 'Bad Request',
      detail: 'The request could not be processed.',
    },
  ],
  [
    HttpStatus.UNAUTHORIZED,
    {
      code: 'UNAUTHORIZED',
      title: 'Unauthorized',
      detail: 'Authentication is required.',
    },
  ],
  [
    HttpStatus.FORBIDDEN,
    {
      code: 'FORBIDDEN',
      title: 'Forbidden',
      detail: 'You are not allowed to perform this action.',
    },
  ],
  [
    HttpStatus.NOT_FOUND,
    {
      code: 'NOT_FOUND',
      title: 'Not Found',
      detail: 'The requested resource was not found.',
    },
  ],
  [
    HttpStatus.CONFLICT,
    {
      code: 'CONFLICT',
      title: 'Conflict',
      detail: 'The request conflicts with the current resource state.',
    },
  ],
  [
    HttpStatus.UNPROCESSABLE_ENTITY,
    {
      code: 'UNPROCESSABLE_ENTITY',
      title: 'Unprocessable Entity',
      detail: 'The request could not be processed.',
    },
  ],
  [
    HttpStatus.TOO_MANY_REQUESTS,
    {
      code: 'TOO_MANY_REQUESTS',
      title: 'Too Many Requests',
      detail: 'Too many requests were received.',
    },
  ],
  [
    HttpStatus.NOT_IMPLEMENTED,
    {
      code: 'NOT_IMPLEMENTED',
      title: 'Not Implemented',
      detail:
        'The requested capability is not implemented on this release trunk.',
    },
  ],
  [
    HttpStatus.BAD_GATEWAY,
    {
      code: 'BAD_GATEWAY',
      title: 'Bad Gateway',
      detail: 'An upstream service could not be reached.',
    },
  ],
]);

/** Converts exceptions into the public Problem Details response shape.
 * @param exception Exception or unknown value raised while handling a request.
 * @param instance Request path used as the Problem Details instance.
 * @param requestId Correlation ID generated for this request.
 * @param isDevelopment Whether safe-to-display unexpected error messages are enabled.
 * @returns A stable HTTP error response with mapped validation details when applicable.
 * @example `mapExceptionToProblemDetails(error, '/api/v1/assets', requestId, false)`
 */
export function mapExceptionToProblemDetails(
  exception: unknown,
  instance: string,
  requestId: string,
  isDevelopment: boolean,
): ProblemDetailsResponse {
  if (exception instanceof ZodValidationException) {
    const zodError = exception.getZodError();

    const errors =
      zodError instanceof ZodError
        ? mapZodIssues(zodError.issues)
        : [
            {
              field: [],
              code: 'INVALID_VALUE' as const,
              message: 'Request data is invalid.',
            },
          ];

    return {
      type: 'about:blank',
      title: 'Request validation failed',
      status: HttpStatus.BAD_REQUEST,
      detail: 'One or more request fields are invalid.',
      instance,
      code: 'VALIDATION_ERROR',
      request_id: requestId,
      errors,
    };
  }

  if (exception instanceof HttpException) {
    return mapHttpException(exception, instance, requestId, isDevelopment);
  }

  return {
    type: 'about:blank',
    title: 'Internal Server Error',
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    detail: getUnexpectedErrorDetail(exception, isDevelopment),
    instance,
    code: 'INTERNAL_SERVER_ERROR',
    request_id: requestId,
  };
}

function mapHttpException(
  exception: HttpException,
  instance: string,
  requestId: string,
  isDevelopment: boolean,
): ProblemDetailsResponse {
  const status = exception.getStatus();
  const presentation = getHttpErrorPresentation(status);
  const response = exception.getResponse();
  const isDeferredBranch = status === Number(HttpStatus.NOT_IMPLEMENTED);
  const isServerError =
    status >= INTERNAL_SERVER_ERROR_THRESHOLD && !isDeferredBranch;
  const branchTag = getHttpExceptionStringField(response, 'branchTag');
  const fallback = getHttpExceptionStringField(response, 'fallback');
  const existingInvitationId = getHttpExceptionStringField(
    response,
    'existing_invitation_id',
  );
  const expiresAt = getHttpExceptionStringField(response, 'expires_at');
  const overrideEligibility = getHttpExceptionStringField(
    response,
    'override_eligibility',
  );
  const conflicts = getHttpExceptionRecordArray(response, 'conflicts');
  const grafanaUrl = getHttpExceptionStringField(response, 'grafana_url');

  return {
    type: 'about:blank',
    title: presentation.title,
    status,
    detail: isServerError
      ? getUnexpectedErrorDetail(exception, isDevelopment)
      : (getHttpExceptionDetail(response) ?? presentation.detail),
    instance,
    code: getHttpExceptionCode(response) ?? presentation.code,
    request_id: requestId,
    ...(branchTag ? { branchTag } : {}),
    ...(fallback ? { fallback } : {}),
    ...(existingInvitationId
      ? { existing_invitation_id: existingInvitationId }
      : {}),
    ...(expiresAt ? { expires_at: expiresAt } : {}),
    ...(overrideEligibility
      ? { override_eligibility: overrideEligibility }
      : {}),
    ...(conflicts ? { conflicts } : {}),
    ...(grafanaUrl ? { grafana_url: grafanaUrl } : {}),
  };
}

function getHttpExceptionRecordArray(
  exceptionResponse: unknown,
  field: string,
): readonly Record<string, unknown>[] | undefined {
  if (!isRecord(exceptionResponse)) return undefined;
  const value = exceptionResponse[field];
  if (!Array.isArray(value)) return undefined;
  const records = value.filter(isRecord);
  return records.length === value.length ? records : undefined;
}

function getHttpExceptionStringField(
  exceptionResponse: unknown,
  field: string,
): string | undefined {
  if (!isRecord(exceptionResponse)) return undefined;
  const value = exceptionResponse[field];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function getHttpExceptionCode(exceptionResponse: unknown): string | undefined {
  return getHttpExceptionStringField(exceptionResponse, 'code');
}

function getHttpErrorPresentation(status: number): HttpErrorPresentation {
  const knownPresentation = HTTP_ERROR_PRESENTATIONS.get(status);

  if (knownPresentation) {
    return knownPresentation;
  }

  if (status >= INTERNAL_SERVER_ERROR_THRESHOLD) {
    return {
      code: 'INTERNAL_SERVER_ERROR',
      title: 'Internal Server Error',
      detail: 'An unexpected error occurred.',
    };
  }

  return {
    code: 'HTTP_ERROR',
    title: 'Request Failed',
    detail: 'The request could not be completed.',
  };
}

function getHttpExceptionDetail(
  exceptionResponse: unknown,
): string | undefined {
  if (typeof exceptionResponse === 'string') {
    return exceptionResponse;
  }

  if (!isRecord(exceptionResponse)) {
    return undefined;
  }

  const message = exceptionResponse['message'];

  if (typeof message === 'string') {
    return message;
  }

  if (Array.isArray(message) && message.length > 0 && message.every(isString)) {
    return message.join('; ');
  }

  return undefined;
}

function getUnexpectedErrorDetail(
  exception: unknown,
  isDevelopment: boolean,
): string {
  if (!isDevelopment || !(exception instanceof Error)) {
    return 'An unexpected error occurred.';
  }

  return exception.message;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

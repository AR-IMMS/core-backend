import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { IncidentListCursor } from '../application/incident-store.port';
import type { IncidentListSort } from '../domain/incident';
import {
  IncidentIdempotencyConflictError,
  IncidentNotFoundError,
  IncidentStateConflictError,
  IncidentValidationError,
} from '../domain/incident.errors';

export function mapDomainError(error: unknown): unknown {
  if (error instanceof IncidentNotFoundError) {
    return new NotFoundException({ message: error.message });
  }
  if (
    error instanceof IncidentStateConflictError ||
    error instanceof IncidentIdempotencyConflictError
  ) {
    return new ConflictException({ message: error.message });
  }
  if (error instanceof IncidentValidationError) {
    return new BadRequestException({ message: error.message });
  }
  return error;
}

export function encodeIncidentCursor(cursor: IncidentListCursor): string {
  const payload: Record<string, unknown> = {
    sort: cursor.sort,
    incident_id: cursor.incidentId,
  };
  if (cursor.timestamp) {
    payload.ts = cursor.timestamp.toISOString();
  }
  if (cursor.severityRank !== undefined) {
    payload.rank = cursor.severityRank;
  }
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeIncidentCursor(
  cursor: string,
  expectedSort: IncidentListSort,
): IncidentListCursor {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      !('incident_id' in parsed) ||
      typeof parsed.incident_id !== 'string' ||
      parsed.incident_id.trim().length === 0
    ) {
      throw new Error('invalid cursor');
    }

    const keys = Object.keys(parsed);
    if (keys.length === 1) {
      if (expectedSort !== 'incident_id_asc') {
        throw new Error('sort mismatch');
      }
      return { sort: 'incident_id_asc', incidentId: parsed.incident_id };
    }

    const record = parsed as Record<string, unknown>;
    if (record.sort !== expectedSort) {
      throw new Error('sort mismatch');
    }

    if (expectedSort === 'incident_id_asc') {
      return { sort: expectedSort, incidentId: parsed.incident_id };
    }

    if (typeof record.ts !== 'string') {
      throw new Error('missing timestamp');
    }
    const ts = new Date(record.ts);
    if (Number.isNaN(ts.getTime())) {
      throw new Error('invalid timestamp');
    }

    if (expectedSort === 'severity_desc') {
      if (
        typeof record.rank !== 'number' ||
        !Number.isInteger(record.rank) ||
        record.rank < 1 ||
        record.rank > 4
      ) {
        throw new Error('invalid severity rank');
      }
      return {
        sort: expectedSort,
        incidentId: parsed.incident_id,
        timestamp: ts,
        severityRank: record.rank,
      };
    }

    return {
      sort: expectedSort,
      incidentId: parsed.incident_id,
      timestamp: ts,
    };
  } catch {
    throw new BadRequestException('Incident cursor is invalid');
  }
}

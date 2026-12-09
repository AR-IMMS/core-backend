import { BadRequestException } from '@nestjs/common';
import type { AuthenticatedHumanContext } from '@modules/iam';
import { getRequestId } from '@platform/http/request-context/request-id';
import { FleetBranchDeferredError } from '../../application/ports/fleet/fleet-errors';
import type { FleetActorContext } from '../../application/ports/fleet/fleet.types';

const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ULID_REGEX = /^[0-9A-HJKMNP-TV-Z]{26}$/i;

export function requireIdempotencyKey(value: string | undefined): string {
  if (!value || !value.trim()) {
    throw new BadRequestException({
      code: 'IDEMPOTENCY_KEY_REQUIRED',
      message: 'Idempotency-Key header (UUIDv4 or ULID) is required.',
    });
  }
  const trimmed = value.trim();
  if (!UUID_V4_REGEX.test(trimmed) && !ULID_REGEX.test(trimmed)) {
    throw new BadRequestException({
      code: 'INVALID_IDEMPOTENCY_KEY',
      message: 'Idempotency-Key header must be a valid UUIDv4 or ULID.',
    });
  }
  return trimmed;
}

export function buildFleetActor(
  principal: AuthenticatedHumanContext,
  request: { id?: unknown },
  idempotencyKey?: string,
): FleetActorContext {
  return {
    actorId: principal.userId,
    actorRole: principal.role,
    requestId: getRequestId(request),
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };
}

export function assertNoDeferredAbacOrTenant(fields: {
  readonly field_abac?: unknown;
  readonly yaml_field_policy?: unknown;
  readonly org_id?: unknown;
  readonly tenant_id?: unknown;
}): void {
  if (
    fields.field_abac !== undefined ||
    fields.yaml_field_policy !== undefined
  ) {
    throw new FleetBranchDeferredError(
      'FIELD_LEVEL_ABAC_DEFERRED',
      'YAML field-level ABAC rules are deferred on this trunk.',
      'BRANCH[G08-P01-FieldLevelABAC]',
    );
  }
  if (fields.org_id !== undefined || fields.tenant_id !== undefined) {
    throw new FleetBranchDeferredError(
      'MULTI_TENANT_FEDERATION_DEFERRED',
      'Multi-tenant org federation is deferred on this trunk.',
      'BRANCH[G08-P01-MultiTenantOrgFederation]',
    );
  }
}

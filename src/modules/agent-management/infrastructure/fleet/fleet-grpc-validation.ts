import {
  EnrollmentOperationStatus,
  GateState,
  TrustStatus,
  type AgentView,
} from '@/generated/arimms/fleet/v1/fleet';
import { FleetProtocolError } from '../../application/ports/fleet/fleet-errors';
import type {
  FleetInstallationView,
  FleetInvitationState,
} from '../../application/ports/fleet/fleet.types';

const MAX_SAFE_JS_BIGINT = 9007199254740991n;
const SAFE_BOUNDED_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function assertBoundedId(value: string | undefined): string {
  if (!value || !SAFE_BOUNDED_ID.test(value)) {
    throw new FleetProtocolError();
  }
  return value;
}

export function assertCanonicalUuid(value: string | undefined): string {
  if (!value || !CANONICAL_UUID.test(value)) {
    throw new FleetProtocolError();
  }
  return value;
}

export function assertUuidV4(value: string | undefined): string {
  if (!value || !UUID_V4.test(value)) {
    throw new FleetProtocolError();
  }
  return value;
}

export function assertNonEmptyString(value: string | undefined): string {
  if (!value || value.trim() !== value) {
    throw new FleetProtocolError();
  }
  return value;
}

export function assertValidDate(value: Date | undefined): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new FleetProtocolError();
  }
  return value;
}

export function parseSafeGateVersion(raw: string): number {
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new FleetProtocolError();
  }
  const parsed = BigInt(raw);
  if (parsed <= 0n || parsed > MAX_SAFE_JS_BIGINT) {
    throw new FleetProtocolError();
  }
  return Number(parsed);
}

export function mapOperationStatus(
  value: EnrollmentOperationStatus,
): FleetInvitationState {
  switch (value) {
    case EnrollmentOperationStatus.ENROLLMENT_OPERATION_STATUS_PENDING:
      return 'PENDING';
    case EnrollmentOperationStatus.ENROLLMENT_OPERATION_STATUS_EXCHANGED:
      return 'REDEEMED';
    case EnrollmentOperationStatus.ENROLLMENT_OPERATION_STATUS_CANCELLED:
      return 'CANCELLED';
    case EnrollmentOperationStatus.ENROLLMENT_OPERATION_STATUS_EXPIRED:
      return 'EXPIRED';
    default:
      throw new FleetProtocolError();
  }
}

export function mapTrustStatus(
  value: TrustStatus,
): FleetInstallationView['status'] {
  switch (value) {
    case TrustStatus.TRUST_STATUS_ACTIVE:
      return 'ACTIVE';
    case TrustStatus.TRUST_STATUS_REVOKED:
      return 'REVOKED';
    case TrustStatus.TRUST_STATUS_UNKNOWN:
      return 'UNKNOWN';
    default:
      throw new FleetProtocolError();
  }
}

export function mapGateState(value: GateState): 'OPEN' | 'CLOSED' {
  switch (value) {
    case GateState.GATE_STATE_OPEN:
      return 'OPEN';
    case GateState.GATE_STATE_CLOSED:
      return 'CLOSED';
    default:
      throw new FleetProtocolError();
  }
}

export function mapAgentView(
  agent: AgentView | undefined,
): FleetInstallationView {
  if (!agent) {
    throw new FleetProtocolError();
  }
  const installationId = assertCanonicalUuid(agent.agentId);
  const status = mapTrustStatus(agent.trustStatus);
  if (status === 'UNKNOWN') {
    if (agent.enrollmentId !== undefined || agent.nodeId !== undefined) {
      throw new FleetProtocolError();
    }
    return { installationId, nodeId: null, status };
  }
  const enrollmentId = assertUuidV4(agent.enrollmentId);
  const nodeId =
    agent.nodeId === undefined ? null : assertBoundedId(agent.nodeId);
  return {
    installationId,
    nodeId,
    status,
    fleetBindingId: enrollmentId,
  };
}

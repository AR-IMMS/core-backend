import {
  ConfigState,
  ConnectivityStatus,
  EnrollmentOperationStatus,
  ManagedByStatus,
  TrustStatus,
  type AgentView,
  type InvitationSummary,
} from '@/generated/arimms/fleet/v1/fleet';
import { FleetProtocolError } from '../../application/ports/fleet/fleet-errors';
import type {
  FleetConfigState,
  FleetConnectivityStatus,
  FleetInstallationView,
  FleetInvitationListItem,
  FleetInvitationState,
  FleetManagedByStatus,
} from '../../application/ports/fleet/fleet.types';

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

export function mapConnectivityStatus(
  value: ConnectivityStatus | undefined,
): FleetConnectivityStatus | undefined {
  if (
    value === undefined ||
    value === ConnectivityStatus.CONNECTIVITY_STATUS_UNSPECIFIED
  ) {
    return undefined;
  }
  switch (value) {
    case ConnectivityStatus.CONNECTIVITY_STATUS_ONLINE:
      return 'ONLINE';
    case ConnectivityStatus.CONNECTIVITY_STATUS_OFFLINE:
      return 'OFFLINE';
    default:
      throw new FleetProtocolError();
  }
}

export function mapManagedByStatus(
  value: ManagedByStatus | undefined,
): FleetManagedByStatus | null {
  if (
    value === undefined ||
    value === ManagedByStatus.MANAGED_BY_STATUS_UNSPECIFIED
  ) {
    return null;
  }
  switch (value) {
    case ManagedByStatus.MANAGED_BY_STATUS_MANUAL:
      return 'MANUAL';
    case ManagedByStatus.MANAGED_BY_STATUS_POLICY:
      return 'POLICY';
    default:
      throw new FleetProtocolError();
  }
}

export function mapConfigState(
  value: ConfigState | undefined,
): FleetConfigState | undefined {
  if (value === undefined || value === ConfigState.CONFIG_STATE_UNSPECIFIED) {
    return undefined;
  }
  switch (value) {
    case ConfigState.CONFIG_STATE_UNASSIGNED:
      return 'UNASSIGNED';
    case ConfigState.CONFIG_STATE_PENDING:
      return 'PENDING';
    case ConfigState.CONFIG_STATE_CONVERGED:
      return 'CONVERGED';
    case ConfigState.CONFIG_STATE_ERROR:
      return 'ERROR';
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
  const connectivity = mapConnectivityStatus(agent.connectivity) ?? 'OFFLINE';
  const managedBy = mapManagedByStatus(agent.managedBy);
  const configState = mapConfigState(agent.configState) ?? 'UNASSIGNED';
  const lastSeenAt =
    agent.lastSeenAt !== undefined
      ? assertValidDate(agent.lastSeenAt).toISOString()
      : null;
  const startedAt =
    agent.startedAt !== undefined
      ? assertValidDate(agent.startedAt).toISOString()
      : null;
  const policy =
    managedBy === 'POLICY' && agent.policy?.id
      ? {
          id: assertBoundedId(agent.policy.id),
          name: agent.policy.name || agent.policy.id,
        }
      : null;
  const enriched = {
    connectivity,
    lastSeenAt,
    configState,
    managedBy,
    os: agent.os !== undefined && agent.os !== '' ? agent.os : null,
    osVersion:
      agent.osVersion !== undefined && agent.osVersion !== ''
        ? agent.osVersion
        : null,
    env: agent.env !== undefined && agent.env !== '' ? agent.env : null,
    hostname:
      agent.hostname !== undefined && agent.hostname !== ''
        ? agent.hostname
        : null,
    primaryIp:
      agent.primaryIp !== undefined && agent.primaryIp !== ''
        ? agent.primaryIp
        : null,
    collectorVersion:
      agent.collectorVersion !== undefined && agent.collectorVersion !== ''
        ? agent.collectorVersion
        : null,
    startedAt,
    policy,
  };
  if (status === 'UNKNOWN') {
    if (agent.enrollmentId !== undefined || agent.nodeId !== undefined) {
      throw new FleetProtocolError();
    }
    return { installationId, nodeId: null, status, ...enriched };
  }
  const enrollmentId = assertUuidV4(agent.enrollmentId);
  const nodeId =
    agent.nodeId === undefined ? null : assertBoundedId(agent.nodeId);
  return {
    installationId,
    nodeId,
    status,
    fleetBindingId: enrollmentId,
    ...enriched,
  };
}

export function mapInvitationSummary(
  raw: InvitationSummary | undefined,
): FleetInvitationListItem {
  if (!raw) {
    throw new FleetProtocolError();
  }
  const invitationId = assertBoundedId(raw.invitationId);
  const nodeId = assertBoundedId(raw.nodeId);
  const status = mapOperationStatus(raw.status);
  const expiresAt = assertValidDate(raw.expiresAt).toISOString();
  const createdBy = assertNonEmptyString(raw.createdBy);
  const targetAgentId =
    raw.targetAgentId !== undefined
      ? assertCanonicalUuid(raw.targetAgentId)
      : undefined;
  const agentId =
    raw.agentId !== undefined ? assertCanonicalUuid(raw.agentId) : undefined;
  const enrollmentId =
    raw.enrollmentId !== undefined ? assertUuidV4(raw.enrollmentId) : undefined;
  const createdAt =
    raw.createdAt !== undefined
      ? assertValidDate(raw.createdAt).toISOString()
      : undefined;
  return {
    invitationId,
    nodeId,
    status,
    expiresAt,
    createdBy,
    ...(targetAgentId !== undefined ? { targetAgentId } : {}),
    ...(agentId !== undefined ? { agentId } : {}),
    ...(enrollmentId !== undefined ? { enrollmentId } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
  };
}

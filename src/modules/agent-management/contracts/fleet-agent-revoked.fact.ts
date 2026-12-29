import {
  businessFactVersion,
  type BusinessFactEnvelope,
} from '@platform/events';

export const FLEET_AGENT_REVOKED_EVENT_TYPE =
  'agent-management.fleet.agent.revoked' as const;
export const FLEET_AGENT_REVOKED_EVENT_VERSION = businessFactVersion(1);

/**
 * Canonical revocation reasons for Fleet Agent bindings.
 * Note: 'ASSET_UNMAPPED' is retained for legacy/historical event compatibility (no longer emitted by rack unmap).
 */
export type FleetRevocationReason =
  | 'MANUAL_UNLINK'
  | 'ASSET_UNMAPPED'
  | 'ASSET_RETIRED'
  | 'ASSET_PURGED'
  | 'AGENT_UNINSTALLED';

export const FLEET_REVOCATION_REASONS: readonly FleetRevocationReason[] = [
  'MANUAL_UNLINK',
  'ASSET_UNMAPPED',
  'ASSET_RETIRED',
  'ASSET_PURGED',
  'AGENT_UNINSTALLED',
];

export interface FleetAgentRevokedPayload {
  readonly binding_id: string | null;
  readonly agent_id: string | null;
  readonly enrollment_id: string | null;
  readonly node_id: string;
  readonly reason: FleetRevocationReason;
  readonly revoked_by: string;
}

export type FleetAgentRevokedFact = BusinessFactEnvelope<
  FleetAgentRevokedPayload,
  typeof FLEET_AGENT_REVOKED_EVENT_TYPE,
  typeof FLEET_AGENT_REVOKED_EVENT_VERSION
>;

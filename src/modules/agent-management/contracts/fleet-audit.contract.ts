/** Public audit selector contract for completed Fleet agent lifecycle facts. */
export const FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR = {
  producer: 'agent-management',
  resourceType: 'agent-management.fleet-binding',
  actions: [
    'agent_management.fleet_enrollment.synchronized',
    'agent_management.fleet_binding.revoked',
  ],
  agentIdField: 'agent_id',
} as const;

export const FLEET_AUDIT_PRODUCER = 'agent-management' as const;
export const FLEET_AUDIT_AGENT_ID_FIELD = 'agent_id' as const;
export const FLEET_AUDIT_REVISION_ID_FIELD = 'revision_id' as const;

export const FLEET_AUDIT_ACTIONS = {
  ENROLLMENT_SYNCHRONIZED: 'agent_management.fleet_enrollment.synchronized',
  BINDING_REVOKED: 'agent_management.fleet_binding.revoked',
  REVISION_CREATED: 'fleet.revision.created',
  REVISION_COMPOSED: 'fleet.revision.composed',
  CONFIGURATION_CREATED: 'fleet.configuration.created',
  CONFIGURATION_UPDATED: 'fleet.configuration.updated',
  ASSIGNMENT_UPDATED: 'fleet.assignment.updated',
  ASSIGNMENT_ROLLED_BACK: 'fleet.assignment.rolled_back',
  ASSIGNMENT_MANUAL_RELEASED: 'fleet.assignment.manual_released',
  DEPLOYMENT_CREATED: 'fleet.deployment.created',
  DEPLOYMENT_RESUMED: 'fleet.deployment.resumed',
  DEPLOYMENT_CANCELLED: 'fleet.deployment.cancelled',
  DEPLOYMENT_TARGET_ROLLED_BACK: 'fleet.deployment.target_rolled_back',
  POLICY_CREATED: 'fleet.policy.created',
  POLICY_UPDATED: 'fleet.policy.updated',
  POLICY_DELETED: 'fleet.policy.deleted',
  SNAPSHOT_CAPTURED: 'fleet.snapshot.captured',
  PREVIEW_EXECUTED: 'fleet.preview.executed',
  COLLECTOR_RESTART_REQUESTED: 'fleet.collector.restart_requested',
} as const;

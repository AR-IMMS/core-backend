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

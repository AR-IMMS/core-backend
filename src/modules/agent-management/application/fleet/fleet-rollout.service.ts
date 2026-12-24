import {
  FLEET_AUDIT_ACTIONS,
  FLEET_AUDIT_AGENT_ID_FIELD,
  FLEET_AUDIT_REVISION_ID_FIELD,
} from '../../contracts';
import type {
  AssignmentView,
  CreateDeploymentResult,
  DeploymentView,
  FleetRolloutPort,
  ListDeploymentTargetsResult,
  ListDeploymentsResult,
  ListPoliciesResult,
  PolicyEvaluationResult,
  RollbackDeploymentTargetResult,
} from '../ports/fleet/fleet-rollout.port';
import type { FleetActorContext } from '../ports/fleet/fleet.types';
import type { FleetAuditEmitter } from './fleet-audit-emitter';

export class FleetRolloutService {
  constructor(
    private readonly port: FleetRolloutPort,
    private readonly audit: FleetAuditEmitter,
  ) {}

  getAssignment(
    agentId: string,
    actor: FleetActorContext,
  ): Promise<AssignmentView> {
    return this.port.getAssignment(agentId, actor);
  }

  async assignAgent(
    input: {
      readonly agentId: string;
      readonly revisionId: string;
      readonly idempotencyKey: string;
    },
    actor: FleetActorContext,
  ): Promise<AssignmentView> {
    const result = await this.port.assignAgent(input, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.ASSIGNMENT_UPDATED,
      resourceType: 'fleet.assignment',
      resourceId: result.agent_id,
      changes: [
        { field: FLEET_AUDIT_AGENT_ID_FIELD, after: result.agent_id },
        {
          field: FLEET_AUDIT_REVISION_ID_FIELD,
          after: result.desired_revision_id,
        },
        { field: 'managed_by', after: result.managed_by },
        { field: 'state', after: result.state },
      ],
    });
    return result;
  }

  async rollbackAgent(
    input: {
      readonly agentId: string;
      readonly targetRevisionId?: string;
      readonly idempotencyKey: string;
    },
    actor: FleetActorContext,
  ): Promise<AssignmentView> {
    const result = await this.port.rollbackAgent(input, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.ASSIGNMENT_ROLLED_BACK,
      resourceType: 'fleet.assignment',
      resourceId: result.agent_id,
      changes: [
        { field: FLEET_AUDIT_AGENT_ID_FIELD, after: result.agent_id },
        {
          field: FLEET_AUDIT_REVISION_ID_FIELD,
          after: result.desired_revision_id,
        },
        ...(result.previous_revision_id
          ? [
              {
                field: 'previous_revision_id',
                after: result.previous_revision_id,
              },
            ]
          : []),
        { field: 'state', after: result.state },
      ],
    });
    return result;
  }

  async releaseManualOwnership(
    agentId: string,
    actor: FleetActorContext,
  ): Promise<AssignmentView> {
    const result = await this.port.releaseManualOwnership(agentId, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.ASSIGNMENT_MANUAL_RELEASED,
      resourceType: 'fleet.assignment',
      resourceId: result.agent_id,
      changes: [
        { field: FLEET_AUDIT_AGENT_ID_FIELD, after: result.agent_id },
        { field: 'managed_by', after: result.managed_by },
        { field: 'state', after: result.state },
      ],
    });
    return result;
  }

  async createDeployment(
    input: {
      readonly revisionId: string;
      readonly targetAgentIds: readonly string[];
      readonly forceOverride?: boolean;
      readonly idempotencyKey: string;
      readonly targetQuery?: string;
      readonly canaryPercent?: number;
      readonly strategy?: string;
      readonly scheduledAt?: Date;
      readonly autoRollback?: boolean;
      readonly waveSize?: number;
      readonly failureThresholdPercent?: number;
    },
    actor: FleetActorContext,
  ): Promise<CreateDeploymentResult> {
    const result = await this.port.createDeployment(input, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.DEPLOYMENT_CREATED,
      resourceType: 'fleet.deployment',
      resourceId: result.deployment.deployment_id,
      changes: [
        { field: 'deployment_id', after: result.deployment.deployment_id },
        {
          field: FLEET_AUDIT_REVISION_ID_FIELD,
          after: result.deployment.revision_id,
        },
        { field: 'target_count', after: result.deployment.summary.total },
        { field: 'force_override', after: result.deployment.force_override },
        ...(input.targetAgentIds.length === 1
          ? [
              {
                field: FLEET_AUDIT_AGENT_ID_FIELD,
                after: input.targetAgentIds[0],
              },
            ]
          : []),
      ],
    });
    return result;
  }

  listDeployments(
    query: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly status?: string;
      readonly configId?: string;
      readonly revisionId?: string;
    },
    actor: FleetActorContext,
  ): Promise<ListDeploymentsResult> {
    return this.port.listDeployments(query, actor);
  }

  getDeployment(
    deploymentId: string,
    actor: FleetActorContext,
  ): Promise<DeploymentView> {
    return this.port.getDeployment(deploymentId, actor);
  }

  listDeploymentTargets(
    query: {
      readonly deploymentId: string;
      readonly cursor?: string;
      readonly limit?: number;
      readonly waveIndex?: number;
      readonly state?: string;
      readonly assignmentState?: string;
    },
    actor: FleetActorContext,
  ): Promise<ListDeploymentTargetsResult> {
    return this.port.listDeploymentTargets(query, actor);
  }

  async resumeDeployment(
    input: {
      readonly deploymentId: string;
      readonly idempotencyKey: string;
    },
    actor: FleetActorContext,
  ): Promise<DeploymentView> {
    const result = await this.port.resumeDeployment(input, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.DEPLOYMENT_RESUMED,
      resourceType: 'fleet.deployment',
      resourceId: result.deployment_id,
      changes: [
        { field: 'deployment_id', after: result.deployment_id },
        { field: 'status', after: result.status },
        { field: 'current_wave', after: result.current_wave },
      ],
    });
    return result;
  }

  async cancelDeployment(
    input: {
      readonly deploymentId: string;
      readonly idempotencyKey: string;
    },
    actor: FleetActorContext,
  ): Promise<DeploymentView> {
    const result = await this.port.cancelDeployment(input, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.DEPLOYMENT_CANCELLED,
      resourceType: 'fleet.deployment',
      resourceId: result.deployment_id,
      changes: [
        { field: 'deployment_id', after: result.deployment_id },
        { field: 'status', after: result.status },
        { field: 'skipped_count', after: result.summary.skipped },
      ],
    });
    return result;
  }

  async rollbackDeploymentTarget(
    input: {
      readonly deploymentId: string;
      readonly agentId: string;
      readonly idempotencyKey: string;
      readonly atomicAll?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<RollbackDeploymentTargetResult> {
    const result = await this.port.rollbackDeploymentTarget(input, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.DEPLOYMENT_TARGET_ROLLED_BACK,
      resourceType: 'fleet.deployment',
      resourceId: result.deployment_id,
      changes: [
        { field: 'deployment_id', after: result.deployment_id },
        { field: FLEET_AUDIT_AGENT_ID_FIELD, after: result.agent_id },
        ...(result.assignment?.desired_revision_id
          ? [
              {
                field: FLEET_AUDIT_REVISION_ID_FIELD,
                after: result.assignment.desired_revision_id,
              },
            ]
          : []),
        { field: 'state', after: result.target_state },
      ],
    });
    return result;
  }

  async createPolicy(
    input: {
      readonly name: string;
      readonly selector: Readonly<Record<string, string>>;
      readonly desiredRevisionId: string;
      readonly enabled: boolean;
      readonly idempotencyKey?: string;
      readonly selectorCel?: string;
      readonly priority?: number;
      readonly remediationScript?: string;
    },
    actor: FleetActorContext,
  ): Promise<PolicyEvaluationResult> {
    const result = await this.port.createPolicy(input, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.POLICY_CREATED,
      resourceType: 'fleet.policy',
      resourceId: result.policy.policy_id,
      changes: [
        { field: 'policy_id', after: result.policy.policy_id },
        {
          field: FLEET_AUDIT_REVISION_ID_FIELD,
          after: result.policy.desired_revision_id,
        },
        { field: 'enabled', after: result.policy.enabled },
        {
          field: 'overridden_warnings',
          after: result.overridden_warnings.map((w) => w.agent_id),
        },
      ],
    });
    return result;
  }

  listPolicies(
    query: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly enabled?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<ListPoliciesResult> {
    return this.port.listPolicies(query, actor);
  }

  getPolicy(
    policyId: string,
    actor: FleetActorContext,
  ): Promise<PolicyEvaluationResult> {
    return this.port.getPolicy(policyId, actor);
  }

  async updatePolicy(
    input: {
      readonly policyId: string;
      readonly name?: string;
      readonly selector?: Readonly<Record<string, string>>;
      readonly clearSelector?: boolean;
      readonly desiredRevisionId?: string;
      readonly enabled?: boolean;
      readonly selectorCel?: string;
      readonly clearSelectorCel?: boolean;
      readonly priority?: number;
      readonly remediationScript?: string;
    },
    actor: FleetActorContext,
  ): Promise<PolicyEvaluationResult> {
    const result = await this.port.updatePolicy(input, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.POLICY_UPDATED,
      resourceType: 'fleet.policy',
      resourceId: result.policy.policy_id,
      changes: [
        { field: 'policy_id', after: result.policy.policy_id },
        {
          field: FLEET_AUDIT_REVISION_ID_FIELD,
          after: result.policy.desired_revision_id,
        },
        { field: 'enabled', after: result.policy.enabled },
        {
          field: 'overridden_warnings',
          after: result.overridden_warnings.map((w) => w.agent_id),
        },
      ],
    });
    return result;
  }

  async deletePolicy(
    policyId: string,
    actor: FleetActorContext,
  ): Promise<void> {
    await this.port.deletePolicy(policyId, actor);
    await this.audit.emit({
      actor,
      action: FLEET_AUDIT_ACTIONS.POLICY_DELETED,
      resourceType: 'fleet.policy',
      resourceId: policyId,
      changes: [{ field: 'policy_id', after: policyId }],
    });
  }
}

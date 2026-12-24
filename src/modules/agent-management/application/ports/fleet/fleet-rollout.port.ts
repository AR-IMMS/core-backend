import type { FleetActorContext } from './fleet.types';

export interface AssignmentView {
  readonly agent_id: string;
  readonly enrollment_id: string;
  readonly managed_by: string;
  readonly owner_id: string;
  readonly desired_revision_id: string;
  readonly desired_hash: string;
  readonly previous_revision_id?: string;
  readonly reported_hash?: string;
  readonly effective_hash?: string;
  readonly state: string;
  readonly last_error?: string;
  readonly updated_by: string;
  readonly updated_at: string;
  readonly effective_at?: string;
}

export interface DeploymentSummaryView {
  readonly total: number;
  readonly queued: number;
  readonly dispatched: number;
  readonly skipped: number;
  readonly pending: number;
  readonly converged: number;
  readonly error: number;
}

export interface DeploymentTargetView {
  readonly agent_id: string;
  readonly hostname: string | null;
  readonly state: string;
  readonly assignment_state: string | null;
  readonly skip_reason: string | null;
  readonly can_rollback: boolean;
  readonly last_error: string | null;
  readonly wave_index: number;
  readonly updated_at: string;
}

export interface DeploymentView {
  readonly deployment_id: string;
  readonly config_id: string | null;
  readonly revision_id: string;
  readonly revision_version: number | null;
  readonly revision_hash: string;
  readonly force_override: boolean;
  readonly status: string;
  readonly strategy: string;
  readonly canary_percent: number | null;
  readonly scheduled_at: string | null;
  readonly current_wave: number;
  readonly total_waves: number;
  readonly paused_reason: string | null;
  readonly auto_rollback: boolean;
  readonly summary: DeploymentSummaryView;
  readonly created_by: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ListDeploymentTargetsResult {
  readonly items: readonly DeploymentTargetView[];
  readonly next_cursor: string | null;
}

export interface CreateDeploymentResult {
  readonly deployment: DeploymentView;
  readonly deduplicated: boolean;
}

export interface ListDeploymentsResult {
  readonly items: readonly DeploymentView[];
  readonly next_cursor: string | null;
}

export interface RollbackDeploymentTargetResult {
  readonly deployment_id: string;
  readonly agent_id: string;
  readonly target_state: string;
  readonly assignment?: AssignmentView;
}

export interface PolicyView {
  readonly policy_id: string;
  readonly name: string;
  readonly selector: Readonly<Record<string, string>>;
  readonly selector_cel?: string;
  readonly priority: number;
  readonly desired_revision_id: string;
  readonly enabled: boolean;
  readonly created_by: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface PolicyOverrideWarningView {
  readonly agent_id: string;
  readonly winning_policy_id: string;
  readonly winning_policy_name: string;
}

export interface PolicyEvaluationResult {
  readonly policy: PolicyView;
  readonly matched_agents: readonly string[];
  readonly overridden_warnings: readonly PolicyOverrideWarningView[];
  readonly overridden_manual_agents: readonly string[];
}

export interface PolicySummaryItemView {
  readonly policy: PolicyView;
  readonly matched_count: number;
  readonly overridden_warning_count: number;
  readonly overridden_manual_count: number;
}

export interface ListPoliciesResult {
  readonly items: readonly PolicySummaryItemView[];
  readonly next_cursor: string | null;
}

export interface FleetRolloutPort {
  getAssignment(
    agentId: string,
    actor: FleetActorContext,
  ): Promise<AssignmentView>;

  assignAgent(
    input: {
      readonly agentId: string;
      readonly revisionId: string;
      readonly idempotencyKey: string;
    },
    actor: FleetActorContext,
  ): Promise<AssignmentView>;

  rollbackAgent(
    input: {
      readonly agentId: string;
      readonly targetRevisionId?: string;
      readonly idempotencyKey: string;
    },
    actor: FleetActorContext,
  ): Promise<AssignmentView>;

  releaseManualOwnership(
    agentId: string,
    actor: FleetActorContext,
  ): Promise<AssignmentView>;

  createDeployment(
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
  ): Promise<CreateDeploymentResult>;

  listDeployments(
    query: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly status?: string;
      readonly configId?: string;
      readonly revisionId?: string;
    },
    actor: FleetActorContext,
  ): Promise<ListDeploymentsResult>;

  getDeployment(
    deploymentId: string,
    actor: FleetActorContext,
  ): Promise<DeploymentView>;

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
  ): Promise<ListDeploymentTargetsResult>;

  resumeDeployment(
    input: {
      readonly deploymentId: string;
      readonly idempotencyKey: string;
    },
    actor: FleetActorContext,
  ): Promise<DeploymentView>;

  cancelDeployment(
    input: {
      readonly deploymentId: string;
      readonly idempotencyKey: string;
    },
    actor: FleetActorContext,
  ): Promise<DeploymentView>;

  rollbackDeploymentTarget(
    input: {
      readonly deploymentId: string;
      readonly agentId: string;
      readonly idempotencyKey: string;
      readonly atomicAll?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<RollbackDeploymentTargetResult>;

  createPolicy(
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
  ): Promise<PolicyEvaluationResult>;

  listPolicies(
    query: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly enabled?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<ListPoliciesResult>;

  getPolicy(
    policyId: string,
    actor: FleetActorContext,
  ): Promise<PolicyEvaluationResult>;

  updatePolicy(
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
  ): Promise<PolicyEvaluationResult>;

  deletePolicy(policyId: string, actor: FleetActorContext): Promise<void>;
}

export const FLEET_ROLLOUT_PORT = Symbol('FLEET_ROLLOUT_PORT');

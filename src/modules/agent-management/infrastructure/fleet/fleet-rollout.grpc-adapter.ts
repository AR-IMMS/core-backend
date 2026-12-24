import type { OnModuleDestroy } from '@nestjs/common';
import {
  AssignmentState,
  DeploymentStatus,
  DeploymentTargetState,
  ManagedBy,
  RolloutServiceClient,
  type AssignAgentResponse,
  type Assignment,
  type CancelDeploymentResponse,
  type CreateDeploymentResponse,
  type CreatePolicyResponse,
  type DeletePolicyResponse,
  type Deployment,
  type DeploymentSummaryItem,
  type DeploymentTarget,
  type GetAssignmentResponse,
  type GetDeploymentResponse,
  type GetPolicyResponse,
  type ListDeploymentTargetsResponse,
  type ListDeploymentsResponse,
  type ListPoliciesResponse,
  type Policy,
  type PolicyOverrideWarning,
  type ReleaseManualOwnershipResponse,
  type ResumeDeploymentResponse,
  type RollbackAgentResponse,
  type RollbackDeploymentTargetResponse,
  type UpdatePolicyResponse,
} from '@/generated-fleet/fleet/rollout/v1/rollout';
import type {
  AssignmentView,
  CreateDeploymentResult,
  DeploymentTargetView,
  DeploymentView,
  FleetRolloutPort,
  ListDeploymentTargetsResult,
  ListDeploymentsResult,
  ListPoliciesResult,
  PolicyEvaluationResult,
  PolicyOverrideWarningView,
  PolicyView,
  RollbackDeploymentTargetResult,
} from '../../application/ports/fleet/fleet-rollout.port';
import type { FleetActorContext } from '../../application/ports/fleet/fleet.types';
import { FleetGrpcClient } from './fleet-grpc-client';

export class FleetRolloutGrpcAdapter
  implements FleetRolloutPort, OnModuleDestroy
{
  private readonly stub: RolloutServiceClient | null;

  constructor(
    private readonly client: FleetGrpcClient,
    stub?: RolloutServiceClient,
  ) {
    this.stub =
      stub ??
      client.createServiceClient(
        (target, creds, opts) => new RolloutServiceClient(target, creds, opts),
      );
  }

  onModuleDestroy(): void {
    this.stub?.close();
  }

  async getAssignment(
    agentId: string,
    actor: FleetActorContext,
  ): Promise<AssignmentView> {
    const res = await this.client.invokeGateway<
      RolloutServiceClient,
      GetAssignmentResponse
    >(
      this.stub,
      (stub, md, opts, cb) => stub.getAssignment({ agentId }, md, opts, cb),
      { actor, readOnly: true, retryable: true },
    );
    return mapAssignment(res.assignment);
  }

  async assignAgent(
    input: {
      readonly agentId: string;
      readonly revisionId: string;
      readonly idempotencyKey: string;
    },
    actor: FleetActorContext,
  ): Promise<AssignmentView> {
    const res = await this.client.invokeGateway<
      RolloutServiceClient,
      AssignAgentResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.assignAgent(
          {
            agentId: input.agentId,
            revisionId: input.revisionId,
            idempotencyKey: input.idempotencyKey,
          },
          md,
          opts,
          cb,
        ),
      {
        actor: { ...actor, idempotencyKey: input.idempotencyKey },
        readOnly: false,
        retryable: false,
      },
    );
    return mapAssignment(res.assignment);
  }

  async rollbackAgent(
    input: {
      readonly agentId: string;
      readonly targetRevisionId?: string;
      readonly idempotencyKey: string;
    },
    actor: FleetActorContext,
  ): Promise<AssignmentView> {
    const res = await this.client.invokeGateway<
      RolloutServiceClient,
      RollbackAgentResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.rollbackAgent(
          {
            agentId: input.agentId,
            targetRevisionId: input.targetRevisionId ?? '',
            idempotencyKey: input.idempotencyKey,
          },
          md,
          opts,
          cb,
        ),
      {
        actor: { ...actor, idempotencyKey: input.idempotencyKey },
        readOnly: false,
        retryable: false,
      },
    );
    return mapAssignment(res.assignment);
  }

  async releaseManualOwnership(
    agentId: string,
    actor: FleetActorContext,
  ): Promise<AssignmentView> {
    const res = await this.client.invokeGateway<
      RolloutServiceClient,
      ReleaseManualOwnershipResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.releaseManualOwnership(
          { agentId, idempotencyKey: actor.idempotencyKey ?? '' },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: false, retryable: false },
    );
    return mapAssignment(res.assignment);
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
    const res = await this.client.invokeGateway<
      RolloutServiceClient,
      CreateDeploymentResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.createDeployment(
          {
            revisionId: input.revisionId,
            targetAgentIds: [...input.targetAgentIds],
            forceOverride: input.forceOverride ?? false,
            idempotencyKey: input.idempotencyKey,
            targetQuery: input.targetQuery ?? '',
            canaryPercent: input.canaryPercent ?? 0,
            strategy: input.strategy ?? '',
            scheduledAt: input.scheduledAt,
            autoRollback: input.autoRollback ?? false,
            waveSize: input.waveSize ?? 0,
            failureThresholdPercent: input.failureThresholdPercent ?? 0,
          },
          md,
          opts,
          cb,
        ),
      {
        actor: { ...actor, idempotencyKey: input.idempotencyKey },
        readOnly: false,
        retryable: false,
      },
    );
    return {
      deployment: mapDeployment(res.deployment),
      deduplicated: res.deduplicated,
    };
  }

  async listDeployments(
    query: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly status?: string;
      readonly configId?: string;
      readonly revisionId?: string;
    },
    actor: FleetActorContext,
  ): Promise<ListDeploymentsResult> {
    const res = await this.client.invokeGateway<
      RolloutServiceClient,
      ListDeploymentsResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.listDeployments(
          {
            cursor: query.cursor ?? '',
            limit: query.limit ?? 20,
            status: toProtoDeploymentStatus(query.status),
            configId: query.configId ?? '',
            revisionId: query.revisionId ?? '',
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: true, retryable: true },
    );
    return {
      items: res.items.map(mapDeploymentSummaryItem),
      next_cursor: res.nextCursor || null,
    };
  }

  async getDeployment(
    deploymentId: string,
    actor: FleetActorContext,
  ): Promise<DeploymentView> {
    const res = await this.client.invokeGateway<
      RolloutServiceClient,
      GetDeploymentResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.getDeployment({ deploymentId }, md, opts, cb),
      { actor, readOnly: true, retryable: true },
    );
    return mapDeployment(res.deployment);
  }

  async listDeploymentTargets(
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
    const res = await this.client.invokeGateway<
      RolloutServiceClient,
      ListDeploymentTargetsResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.listDeploymentTargets(
          {
            deploymentId: query.deploymentId,
            cursor: query.cursor ?? '',
            limit: query.limit ?? 50,
            ...(query.waveIndex !== undefined
              ? { waveIndex: query.waveIndex }
              : {}),
            state: toProtoTargetState(query.state),
            assignmentState: toProtoAssignmentState(query.assignmentState),
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: true, retryable: true },
    );
    return {
      items: res.items.map(mapTarget),
      next_cursor: res.nextCursor || null,
    };
  }

  async resumeDeployment(
    input: {
      readonly deploymentId: string;
      readonly idempotencyKey: string;
    },
    actor: FleetActorContext,
  ): Promise<DeploymentView> {
    const res = await this.client.invokeGateway<
      RolloutServiceClient,
      ResumeDeploymentResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.resumeDeployment(
          {
            deploymentId: input.deploymentId,
            idempotencyKey: input.idempotencyKey,
          },
          md,
          opts,
          cb,
        ),
      {
        actor: { ...actor, idempotencyKey: input.idempotencyKey },
        readOnly: false,
        retryable: false,
      },
    );
    return mapDeploymentSummaryItem(res.deployment);
  }

  async cancelDeployment(
    input: {
      readonly deploymentId: string;
      readonly idempotencyKey: string;
    },
    actor: FleetActorContext,
  ): Promise<DeploymentView> {
    const res = await this.client.invokeGateway<
      RolloutServiceClient,
      CancelDeploymentResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.cancelDeployment(
          {
            deploymentId: input.deploymentId,
            idempotencyKey: input.idempotencyKey,
          },
          md,
          opts,
          cb,
        ),
      {
        actor: { ...actor, idempotencyKey: input.idempotencyKey },
        readOnly: false,
        retryable: false,
      },
    );
    return mapDeploymentSummaryItem(res.deployment);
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
    const res = await this.client.invokeGateway<
      RolloutServiceClient,
      RollbackDeploymentTargetResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.rollbackDeploymentTarget(
          {
            deploymentId: input.deploymentId,
            agentId: input.agentId,
            idempotencyKey: input.idempotencyKey,
            atomicAll: input.atomicAll ?? false,
          },
          md,
          opts,
          cb,
        ),
      {
        actor: { ...actor, idempotencyKey: input.idempotencyKey },
        readOnly: false,
        retryable: false,
      },
    );
    return {
      deployment_id: res.deploymentId,
      agent_id: res.agentId,
      target_state: mapTargetState(res.targetState),
      ...(res.assignment ? { assignment: mapAssignment(res.assignment) } : {}),
    };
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
    const res = await this.client.invokeGateway<
      RolloutServiceClient,
      CreatePolicyResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.createPolicy(
          {
            name: input.name,
            selector: { ...input.selector },
            desiredRevisionId: input.desiredRevisionId,
            enabled: input.enabled,
            idempotencyKey: input.idempotencyKey ?? '',
            selectorCel: input.selectorCel ?? '',
            priority: input.priority ?? 0,
            remediationScript: input.remediationScript ?? '',
          },
          md,
          opts,
          cb,
        ),
      {
        actor: input.idempotencyKey
          ? { ...actor, idempotencyKey: input.idempotencyKey }
          : actor,
        readOnly: false,
        retryable: false,
      },
    );
    return {
      policy: mapPolicy(res.policy),
      matched_agents: [...res.matchedAgents],
      overridden_warnings: mapPolicyOverrideWarnings(res.overriddenWarnings),
      overridden_manual_agents: [...res.overriddenManualAgents],
    };
  }

  async listPolicies(
    query: {
      readonly cursor?: string;
      readonly limit?: number;
      readonly enabled?: boolean;
    },
    actor: FleetActorContext,
  ): Promise<ListPoliciesResult> {
    const res = await this.client.invokeGateway<
      RolloutServiceClient,
      ListPoliciesResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.listPolicies(
          {
            cursor: query.cursor ?? '',
            limit: query.limit ?? 20,
            ...(query.enabled !== undefined ? { enabled: query.enabled } : {}),
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: true, retryable: true },
    );
    return {
      items: res.items.map((item) => ({
        policy: mapPolicy(item.policy),
        matched_count: item.matchedCount,
        overridden_warning_count: item.overriddenWarningCount,
        overridden_manual_count: item.overriddenManualCount,
      })),
      next_cursor: res.nextCursor || null,
    };
  }

  async getPolicy(
    policyId: string,
    actor: FleetActorContext,
  ): Promise<PolicyEvaluationResult> {
    const res = await this.client.invokeGateway<
      RolloutServiceClient,
      GetPolicyResponse
    >(
      this.stub,
      (stub, md, opts, cb) => stub.getPolicy({ policyId }, md, opts, cb),
      { actor, readOnly: true, retryable: true },
    );
    return {
      policy: mapPolicy(res.policy),
      matched_agents: [...res.matchedAgents],
      overridden_warnings: mapPolicyOverrideWarnings(res.overriddenWarnings),
      overridden_manual_agents: [...res.overriddenManualAgents],
    };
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
    const res = await this.client.invokeGateway<
      RolloutServiceClient,
      UpdatePolicyResponse
    >(
      this.stub,
      (stub, md, opts, cb) =>
        stub.updatePolicy(
          {
            policyId: input.policyId,
            name: input.name ?? '',
            selector: input.selector ? { ...input.selector } : {},
            clearSelector: input.clearSelector ?? false,
            desiredRevisionId: input.desiredRevisionId ?? '',
            ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
            selectorCel: input.selectorCel ?? '',
            clearSelectorCel: input.clearSelectorCel ?? false,
            priority: input.priority ?? 0,
            hasPriority: input.priority !== undefined,
            remediationScript: input.remediationScript ?? '',
          },
          md,
          opts,
          cb,
        ),
      { actor, readOnly: false, retryable: false },
    );
    return {
      policy: mapPolicy(res.policy),
      matched_agents: [...res.matchedAgents],
      overridden_warnings: mapPolicyOverrideWarnings(res.overriddenWarnings),
      overridden_manual_agents: [...res.overriddenManualAgents],
    };
  }

  async deletePolicy(
    policyId: string,
    actor: FleetActorContext,
  ): Promise<void> {
    await this.client.invokeGateway<RolloutServiceClient, DeletePolicyResponse>(
      this.stub,
      (stub, md, opts, cb) => stub.deletePolicy({ policyId }, md, opts, cb),
      { actor, readOnly: false, retryable: false },
    );
  }
}

function mapManagedBy(v: ManagedBy): string {
  switch (v) {
    case ManagedBy.MANAGED_BY_MANUAL:
      return 'MANUAL';
    case ManagedBy.MANAGED_BY_POLICY:
      return 'POLICY';
    default:
      return 'UNSPECIFIED';
  }
}

function mapAssignmentState(v: AssignmentState): string {
  switch (v) {
    case AssignmentState.ASSIGNMENT_STATE_PENDING:
      return 'PENDING';
    case AssignmentState.ASSIGNMENT_STATE_CONVERGED:
      return 'CONVERGED';
    case AssignmentState.ASSIGNMENT_STATE_ERROR:
      return 'ERROR';
    default:
      return 'UNSPECIFIED';
  }
}

function mapDeploymentStatus(v: DeploymentStatus): string {
  switch (v) {
    case DeploymentStatus.DEPLOYMENT_STATUS_IN_PROGRESS:
      return 'IN_PROGRESS';
    case DeploymentStatus.DEPLOYMENT_STATUS_COMPLETED:
      return 'COMPLETED';
    case DeploymentStatus.DEPLOYMENT_STATUS_COMPLETED_WITH_FAILURES:
      return 'COMPLETED_WITH_FAILURES';
    case DeploymentStatus.DEPLOYMENT_STATUS_SCHEDULED:
      return 'SCHEDULED';
    case DeploymentStatus.DEPLOYMENT_STATUS_PAUSED:
      return 'PAUSED';
    case DeploymentStatus.DEPLOYMENT_STATUS_ROLLED_BACK:
      return 'ROLLED_BACK';
    case DeploymentStatus.DEPLOYMENT_STATUS_CANCELLED:
      return 'CANCELLED';
    default:
      return 'UNSPECIFIED';
  }
}

function toProtoDeploymentStatus(v: string | undefined): DeploymentStatus {
  switch (v) {
    case 'IN_PROGRESS':
      return DeploymentStatus.DEPLOYMENT_STATUS_IN_PROGRESS;
    case 'COMPLETED':
      return DeploymentStatus.DEPLOYMENT_STATUS_COMPLETED;
    case 'COMPLETED_WITH_FAILURES':
      return DeploymentStatus.DEPLOYMENT_STATUS_COMPLETED_WITH_FAILURES;
    case 'SCHEDULED':
      return DeploymentStatus.DEPLOYMENT_STATUS_SCHEDULED;
    case 'PAUSED':
      return DeploymentStatus.DEPLOYMENT_STATUS_PAUSED;
    case 'ROLLED_BACK':
      return DeploymentStatus.DEPLOYMENT_STATUS_ROLLED_BACK;
    case 'CANCELLED':
      return DeploymentStatus.DEPLOYMENT_STATUS_CANCELLED;
    default:
      return DeploymentStatus.DEPLOYMENT_STATUS_UNSPECIFIED;
  }
}

function toProtoTargetState(v: string | undefined): DeploymentTargetState {
  switch (v) {
    case 'QUEUED':
      return DeploymentTargetState.DEPLOYMENT_TARGET_STATE_QUEUED;
    case 'DISPATCHED':
      return DeploymentTargetState.DEPLOYMENT_TARGET_STATE_DISPATCHED;
    case 'SKIPPED':
      return DeploymentTargetState.DEPLOYMENT_TARGET_STATE_SKIPPED;
    default:
      return DeploymentTargetState.DEPLOYMENT_TARGET_STATE_UNSPECIFIED;
  }
}

function toProtoAssignmentState(v: string | undefined): AssignmentState {
  switch (v) {
    case 'PENDING':
      return AssignmentState.ASSIGNMENT_STATE_PENDING;
    case 'CONVERGED':
      return AssignmentState.ASSIGNMENT_STATE_CONVERGED;
    case 'ERROR':
      return AssignmentState.ASSIGNMENT_STATE_ERROR;
    default:
      return AssignmentState.ASSIGNMENT_STATE_UNSPECIFIED;
  }
}

function mapTargetState(v: DeploymentTargetState): string {
  switch (v) {
    case DeploymentTargetState.DEPLOYMENT_TARGET_STATE_QUEUED:
      return 'QUEUED';
    case DeploymentTargetState.DEPLOYMENT_TARGET_STATE_DISPATCHED:
      return 'DISPATCHED';
    case DeploymentTargetState.DEPLOYMENT_TARGET_STATE_SKIPPED:
      return 'SKIPPED';
    default:
      return 'UNSPECIFIED';
  }
}

function mapAssignment(a: Assignment | undefined): AssignmentView {
  return {
    agent_id: a?.agentId ?? '',
    enrollment_id: a?.enrollmentId ?? '',
    managed_by: mapManagedBy(a?.managedBy ?? ManagedBy.MANAGED_BY_UNSPECIFIED),
    owner_id: a?.ownerId ?? '',
    desired_revision_id: a?.desiredRevisionId ?? '',
    desired_hash: a?.desiredHash ?? '',
    ...(a?.previousRevisionId
      ? { previous_revision_id: a.previousRevisionId }
      : {}),
    ...(a?.reportedHash ? { reported_hash: a.reportedHash } : {}),
    ...(a?.effectiveHash ? { effective_hash: a.effectiveHash } : {}),
    state: mapAssignmentState(
      a?.state ?? AssignmentState.ASSIGNMENT_STATE_UNSPECIFIED,
    ),
    ...(a?.lastError ? { last_error: a.lastError } : {}),
    updated_by: a?.updatedBy ?? '',
    updated_at: a?.updatedAt?.toISOString() ?? new Date(0).toISOString(),
    ...(a?.effectiveAt ? { effective_at: a.effectiveAt.toISOString() } : {}),
  };
}

function mapTarget(t: DeploymentTarget): DeploymentTargetView {
  return {
    agent_id: t.agentId,
    hostname: t.hostname || null,
    state: mapTargetState(t.state),
    assignment_state:
      t.assignmentState !== undefined &&
      t.assignmentState !== AssignmentState.ASSIGNMENT_STATE_UNSPECIFIED
        ? mapAssignmentState(t.assignmentState)
        : null,
    skip_reason: t.skipReason || null,
    can_rollback: Boolean(t.canRollback),
    last_error: t.lastError || null,
    wave_index: t.waveIndex ?? 0,
    updated_at: t.updatedAt?.toISOString() ?? new Date(0).toISOString(),
  };
}

function mapDeployment(d: Deployment | undefined): DeploymentView {
  const status = mapDeploymentStatus(
    d?.status ?? DeploymentStatus.DEPLOYMENT_STATUS_UNSPECIFIED,
  );
  const strategy = d?.strategy || 'immediate';
  return {
    deployment_id: d?.deploymentId ?? '',
    config_id: d?.configId ? d.configId : null,
    revision_id: d?.revisionId ?? '',
    revision_version:
      d?.revisionVersion && d.revisionVersion > 0 ? d.revisionVersion : null,
    revision_hash: d?.revisionHash ?? '',
    force_override: d?.forceOverride ?? false,
    status,
    strategy,
    canary_percent:
      strategy === 'canary' && d?.canaryPercent ? d.canaryPercent : null,
    scheduled_at: d?.scheduledAt ? d.scheduledAt.toISOString() : null,
    current_wave: d?.currentWave ?? 0,
    total_waves: d?.totalWaves && d.totalWaves > 0 ? d.totalWaves : 1,
    paused_reason:
      status === 'PAUSED' && d?.pausedReason ? d.pausedReason : null,
    auto_rollback: d?.autoRollback ?? false,
    summary: {
      total: d?.summary?.total ?? 0,
      queued: d?.summary?.queued ?? 0,
      dispatched: d?.summary?.dispatched ?? 0,
      skipped: d?.summary?.skipped ?? 0,
      pending: d?.summary?.pending ?? 0,
      converged: d?.summary?.converged ?? 0,
      error: d?.summary?.error ?? 0,
    },
    created_by: d?.createdBy ?? '',
    created_at: d?.createdAt?.toISOString() ?? new Date(0).toISOString(),
    updated_at: d?.updatedAt?.toISOString() ?? new Date(0).toISOString(),
  };
}

function mapDeploymentSummaryItem(
  d: DeploymentSummaryItem | undefined,
): DeploymentView {
  const status = mapDeploymentStatus(
    d?.status ?? DeploymentStatus.DEPLOYMENT_STATUS_UNSPECIFIED,
  );
  const strategy = d?.strategy || 'immediate';
  return {
    deployment_id: d?.deploymentId ?? '',
    config_id: d?.configId ? d.configId : null,
    revision_id: d?.revisionId ?? '',
    revision_version:
      d?.revisionVersion && d.revisionVersion > 0 ? d.revisionVersion : null,
    revision_hash: d?.revisionHash ?? '',
    force_override: d?.forceOverride ?? false,
    status,
    strategy,
    canary_percent:
      strategy === 'canary' && d?.canaryPercent ? d.canaryPercent : null,
    scheduled_at: d?.scheduledAt ? d.scheduledAt.toISOString() : null,
    current_wave: d?.currentWave ?? 0,
    total_waves: d?.totalWaves && d.totalWaves > 0 ? d.totalWaves : 1,
    paused_reason:
      status === 'PAUSED' && d?.pausedReason ? d.pausedReason : null,
    auto_rollback: d?.autoRollback ?? false,
    summary: {
      total: d?.summary?.total ?? 0,
      queued: d?.summary?.queued ?? 0,
      dispatched: d?.summary?.dispatched ?? 0,
      skipped: d?.summary?.skipped ?? 0,
      pending: d?.summary?.pending ?? 0,
      converged: d?.summary?.converged ?? 0,
      error: d?.summary?.error ?? 0,
    },
    created_by: d?.createdBy ?? '',
    created_at: d?.createdAt?.toISOString() ?? new Date(0).toISOString(),
    updated_at: d?.updatedAt?.toISOString() ?? new Date(0).toISOString(),
  };
}

function mapPolicyOverrideWarnings(
  warnings: readonly PolicyOverrideWarning[] | undefined,
): PolicyOverrideWarningView[] {
  return (warnings ?? []).map((w) => ({
    agent_id: w.agentId,
    winning_policy_id: w.winningPolicyId,
    winning_policy_name: w.winningPolicyName,
  }));
}

function mapPolicy(p: Policy | undefined): PolicyView {
  return {
    policy_id: p?.policyId ?? '',
    name: p?.name ?? '',
    selector: { ...(p?.selector ?? {}) },
    selector_cel: p?.selectorCel || undefined,
    priority: p?.priority ?? 0,
    desired_revision_id: p?.desiredRevisionId ?? '',
    enabled: p?.enabled ?? false,
    created_by: p?.createdBy ?? '',
    created_at: p?.createdAt?.toISOString() ?? new Date(0).toISOString(),
    updated_at: p?.updatedAt?.toISOString() ?? new Date(0).toISOString(),
  };
}

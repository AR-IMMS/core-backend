import {
  AssignmentState,
  DeploymentStatus,
  DeploymentTargetState,
  ManagedBy,
  type CreateDeploymentRequest,
  type CreateDeploymentResponse,
  type CreatePolicyRequest,
  type CreatePolicyResponse,
  type GetAssignmentRequest,
  type GetAssignmentResponse,
  type GetDeploymentRequest,
  type GetDeploymentResponse,
  type ListPoliciesRequest,
  type ListPoliciesResponse,
  type RolloutServiceClient,
  type UpdatePolicyRequest,
  type UpdatePolicyResponse,
} from '@/generated-fleet/fleet/rollout/v1/rollout';
import { FleetGrpcClient } from '../fleet-grpc-client';
import { FleetRolloutGrpcAdapter } from '../fleet-rollout.grpc-adapter';

const actor = { actorId: 'admin-1', requestId: 'req-1' };
const agentId = '11111111-1111-4111-8111-111111111111';
const revId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const depId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const polId = 'pppppppp-pppp-4ppp-8ppp-pppppppppppp';

type UnaryMock<Req, Res> = (
  req: Req,
  md: unknown,
  opts: unknown,
  cb: (error: Error | null, response: Res) => void,
) => unknown;

interface RolloutStubHandlers {
  getAssignment?: UnaryMock<GetAssignmentRequest, GetAssignmentResponse>;
  createDeployment?: UnaryMock<
    CreateDeploymentRequest,
    CreateDeploymentResponse
  >;
  getDeployment?: UnaryMock<GetDeploymentRequest, GetDeploymentResponse>;
  createPolicy?: UnaryMock<CreatePolicyRequest, CreatePolicyResponse>;
  updatePolicy?: UnaryMock<UpdatePolicyRequest, UpdatePolicyResponse>;
  listPolicies?: UnaryMock<ListPoliciesRequest, ListPoliciesResponse>;
}

function makeClient(): FleetGrpcClient {
  return new FleetGrpcClient({
    target: '127.0.0.1:18083',
    clientCertificate: '',
    clientKey: '',
    timeoutMs: 1_000,
    maxRetries: 1,
    maxRetryDelayMs: 10,
  });
}

function makeStub(overrides: RolloutStubHandlers = {}): RolloutServiceClient {
  const unexpected = () => {
    throw new Error('unexpected Rollout RPC invocation');
  };
  return {
    getAssignment: unexpected,
    assignAgent: unexpected,
    rollbackAgent: unexpected,
    releaseManualOwnership: unexpected,
    createDeployment: unexpected,
    listDeployments: unexpected,
    getDeployment: unexpected,
    rollbackDeploymentTarget: unexpected,
    createPolicy: unexpected,
    listPolicies: unexpected,
    getPolicy: unexpected,
    updatePolicy: unexpected,
    deletePolicy: unexpected,
    close: jest.fn(),
    ...overrides,
  } as unknown as RolloutServiceClient;
}

describe('FleetRolloutGrpcAdapter (V2 contract)', () => {
  test('maps 3-state Assignment (PENDING | CONVERGED | ERROR) and MANUAL | POLICY authority', async () => {
    const updatedAt = new Date('2026-12-13T05:00:00.000Z');
    const stub = makeStub({
      getAssignment: (_req, _md, _opts, cb) => {
        cb(null, {
          assignment: {
            agentId,
            enrollmentId: 'enroll-1',
            managedBy: ManagedBy.MANAGED_BY_MANUAL,
            ownerId: 'admin-1',
            desiredRevisionId: revId,
            desiredHash: 'a'.repeat(64),
            previousRevisionId: '',
            reportedHash: 'a'.repeat(64),
            effectiveHash: 'e'.repeat(64),
            state: AssignmentState.ASSIGNMENT_STATE_CONVERGED,
            lastError: '',
            updatedBy: 'admin-1',
            updatedAt,
            effectiveAt: updatedAt,
          },
        });
        return {};
      },
    });
    const adapter = new FleetRolloutGrpcAdapter(makeClient(), stub);
    const view = await adapter.getAssignment(agentId, actor);

    expect(view).toEqual({
      agent_id: agentId,
      enrollment_id: 'enroll-1',
      managed_by: 'MANUAL',
      owner_id: 'admin-1',
      desired_revision_id: revId,
      desired_hash: 'a'.repeat(64),
      reported_hash: 'a'.repeat(64),
      effective_hash: 'e'.repeat(64),
      state: 'CONVERGED',
      updated_by: 'admin-1',
      updated_at: updatedAt.toISOString(),
      effective_at: updatedAt.toISOString(),
    });
  });

  test('maps 3-state Deployment targets with joined assignment_state and 7-field summary', async () => {
    const updatedAt = new Date('2026-12-13T05:01:00.000Z');
    const stub = makeStub({
      getDeployment: (_req, _md, _opts, cb) => {
        cb(null, {
          deployment: {
            deploymentId: depId,
            revisionId: revId,
            revisionHash: 'b'.repeat(64),
            forceOverride: false,
            status: DeploymentStatus.DEPLOYMENT_STATUS_IN_PROGRESS,
            strategy: 'immediate',
            canaryPercent: 0,
            currentWave: 0,
            totalWaves: 1,
            autoRollback: false,
            pausedReason: '',
            summary: {
              total: 3,
              queued: 1,
              dispatched: 1,
              skipped: 1,
              pending: 1,
              converged: 0,
              error: 0,
            },
            targets: [
              {
                agentId,
                managedBy: ManagedBy.MANAGED_BY_MANUAL,
                state: DeploymentTargetState.DEPLOYMENT_TARGET_STATE_DISPATCHED,
                assignmentState: AssignmentState.ASSIGNMENT_STATE_PENDING,
                skipReason: '',
                previousRevisionId: '',
                lastError: '',
                waveIndex: 0,
                updatedAt,
              },
              {
                agentId: '22222222-2222-4222-8222-222222222222',
                managedBy: ManagedBy.MANAGED_BY_UNSPECIFIED,
                state: DeploymentTargetState.DEPLOYMENT_TARGET_STATE_SKIPPED,
                assignmentState: AssignmentState.ASSIGNMENT_STATE_UNSPECIFIED,
                skipReason: 'OWNED_BY_MANUAL',
                previousRevisionId: '',
                lastError: '',
                waveIndex: 0,
                updatedAt,
              },
            ],
            createdBy: 'admin-1',
            createdAt: updatedAt,
            updatedAt,
          },
        });
        return {};
      },
    });
    const adapter = new FleetRolloutGrpcAdapter(makeClient(), stub);
    const dep = await adapter.getDeployment(depId, actor);

    expect(dep.summary).toEqual({
      total: 3,
      queued: 1,
      dispatched: 1,
      skipped: 1,
      pending: 1,
      converged: 0,
      error: 0,
    });
    expect(dep.targets?.[0]).toMatchObject({
      agent_id: agentId,
      managed_by: 'MANUAL',
      state: 'DISPATCHED',
      assignment_state: 'PENDING',
    });
    expect(dep.targets?.[1]).toMatchObject({
      state: 'SKIPPED',
      skip_reason: 'OWNED_BY_MANUAL',
    });
    expect(dep.targets?.[1].assignment_state).toBeUndefined();
  });

  test('maps Policy overridden_warnings and list overridden_warning_count', async () => {
    const now = new Date('2026-12-13T05:02:00.000Z');
    const stub = makeStub({
      createPolicy: (_req, _md, _opts, cb) => {
        cb(null, {
          policy: {
            policyId: polId,
            name: 'prod-env',
            selector: { env: 'prod' },
            selectorCel: '',
            priority: 0,
            desiredRevisionId: revId,
            enabled: true,
            createdBy: 'admin-1',
            createdAt: now,
            updatedAt: now,
          },
          matchedAgents: [],
          overriddenWarnings: [
            {
              agentId,
              winningPolicyId: 'winning-pol',
              winningPolicyName: 'prod-os-env',
            },
          ],
          overriddenManualAgents: [],
        });
        return {};
      },
      listPolicies: (_req, _md, _opts, cb) => {
        cb(null, {
          items: [
            {
              policy: {
                policyId: polId,
                name: 'prod-env',
                selector: { env: 'prod' },
                selectorCel: '',
                priority: 0,
                desiredRevisionId: revId,
                enabled: true,
                createdBy: 'admin-1',
                createdAt: now,
                updatedAt: now,
              },
              matchedCount: 0,
              overriddenWarningCount: 1,
              overriddenManualCount: 0,
            },
          ],
          nextCursor: '',
        });
        return {};
      },
    });
    const adapter = new FleetRolloutGrpcAdapter(makeClient(), stub);

    const created = await adapter.createPolicy(
      {
        name: 'prod-env',
        selector: { env: 'prod' },
        desiredRevisionId: revId,
        enabled: true,
      },
      actor,
    );
    expect(created.overridden_warnings).toEqual([
      {
        agent_id: agentId,
        winning_policy_id: 'winning-pol',
        winning_policy_name: 'prod-os-env',
      },
    ]);

    const list = await adapter.listPolicies({}, actor);
    expect(list.items[0]).toMatchObject({
      matched_count: 0,
      overridden_warning_count: 1,
      overridden_manual_count: 0,
    });
  });

  test('maps canary, wave progress, schedule, and auto_rollback fields on createDeployment', async () => {
    const now = new Date('2026-12-17T10:00:00.000Z');
    const scheduledAt = new Date('2026-12-17T12:00:00.000Z');
    const stub = makeStub({
      createDeployment: (req, _md, _opts, cb) => {
        expect(req.strategy).toBe('canary');
        expect(req.canaryPercent).toBe(25);
        expect(req.autoRollback).toBe(true);
        expect(req.failureThresholdPercent).toBe(15);
        cb(null, {
          deduplicated: false,
          deployment: {
            deploymentId: depId,
            revisionId: revId,
            revisionHash: 'b'.repeat(64),
            forceOverride: false,
            status: DeploymentStatus.DEPLOYMENT_STATUS_SCHEDULED,
            strategy: 'canary',
            canaryPercent: 25,
            scheduledAt,
            currentWave: 0,
            totalWaves: 2,
            autoRollback: true,
            pausedReason: '',
            summary: {
              total: 4,
              queued: 4,
              dispatched: 0,
              skipped: 0,
              pending: 0,
              converged: 0,
              error: 0,
            },
            targets: [],
            createdBy: 'admin-1',
            createdAt: now,
            updatedAt: now,
          },
        });
        return {};
      },
    });
    const adapter = new FleetRolloutGrpcAdapter(makeClient(), stub);
    const created = await adapter.createDeployment(
      {
        revisionId: revId,
        targetAgentIds: [agentId],
        idempotencyKey: 'idem-canary-1',
        strategy: 'canary',
        canaryPercent: 25,
        scheduledAt,
        autoRollback: true,
        failureThresholdPercent: 15,
      },
      actor,
    );
    expect(created.deployment).toMatchObject({
      status: 'SCHEDULED',
      strategy: 'canary',
      canary_percent: 25,
      total_waves: 2,
      auto_rollback: true,
      scheduled_at: scheduledAt.toISOString(),
    });
  });

  test('maps selector_cel, clearSelectorCel, and priority on create/updatePolicy', async () => {
    const now = new Date('2026-12-17T10:00:00.000Z');
    const stub = makeStub({
      createPolicy: (req, _md, _opts, cb) => {
        expect(req.selectorCel).toBe("os == 'linux' && priority > 0");
        expect(req.priority).toBe(75);
        cb(null, {
          policy: {
            policyId: 'pol-cel-1',
            name: req.name,
            selector: {},
            selectorCel: req.selectorCel,
            priority: 75,
            desiredRevisionId: revId,
            enabled: true,
            createdBy: 'admin-1',
            createdAt: now,
            updatedAt: now,
          },
          matchedAgents: [],
          overriddenManualAgents: [],
          overriddenWarnings: [],
        });
        return {};
      },
      updatePolicy: (req, _md, _opts, cb) => {
        expect(req.clearSelectorCel).toBe(true);
        expect(req.hasPriority).toBe(true);
        expect(req.priority).toBe(-5);
        cb(null, {
          policy: {
            policyId: 'pol-cel-1',
            name: 'updated',
            selector: { os: 'linux' },
            selectorCel: '',
            priority: -5,
            desiredRevisionId: revId,
            enabled: true,
            createdBy: 'admin-1',
            createdAt: now,
            updatedAt: now,
          },
          matchedAgents: [],
          overriddenManualAgents: [],
          overriddenWarnings: [],
        });
        return {};
      },
    });
    const adapter = new FleetRolloutGrpcAdapter(makeClient(), stub);
    const created = await adapter.createPolicy(
      {
        name: 'cel-policy',
        selector: {},
        selectorCel: "os == 'linux' && priority > 0",
        priority: 75,
        desiredRevisionId: revId,
        enabled: true,
      },
      actor,
    );
    expect(created.policy.selector_cel).toBe("os == 'linux' && priority > 0");
    expect(created.policy.priority).toBe(75);

    const updated = await adapter.updatePolicy(
      {
        policyId: 'pol-cel-1',
        selector: { os: 'linux' },
        clearSelectorCel: true,
        priority: -5,
      },
      actor,
    );
    expect(updated.policy.selector_cel).toBeUndefined();
    expect(updated.policy.priority).toBe(-5);
  });
});

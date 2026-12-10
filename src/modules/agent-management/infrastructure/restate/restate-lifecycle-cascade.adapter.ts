import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RestateClient } from '@platform/orchestration';
import {
  ASSET_LIFECYCLE_CASCADE_EXECUTOR_PORT,
  type AssetLifecycleCascadeExecutorPort,
} from '@modules/asset-topology/contracts';
import type {
  AgentLifecycleCascadePort,
  CascadeBindingTarget,
  CascadeExecutionOutcome,
  CascadeLifecycleAction,
} from '../../contracts/agent-lifecycle-cascade.contract';
import {
  ASSET_LIFECYCLE_CASCADE_SUBMISSION_NAME,
  type AssetLifecycleCascadeSubmissionContract,
} from '../../presentation/restate/asset-lifecycle-cascade-submission.service';
import { signCascadeSubmission } from '../../presentation/restate/cascade-submission-auth';

const DEFAULT_SYNC_WAIT_MS = 10_000;

@Injectable()
export class RestateLifecycleCascadeAdapter implements AgentLifecycleCascadePort {
  constructor(
    private readonly restate: RestateClient,
    private readonly config: ConfigService,
    @Inject(ASSET_LIFECYCLE_CASCADE_EXECUTOR_PORT)
    private readonly executor: AssetLifecycleCascadeExecutorPort,
  ) {}

  isCascadeUnlinkAvailable(): boolean {
    return (
      this.config.get<boolean>('FLEET_UNLINK_API_ENABLED') === true &&
      Boolean(this.config.get<string>('FLEET_OPERATION_SUBMISSION_KEY'))
    );
  }

  async executeCascade(input: {
    readonly operationId: string;
    readonly nodeId: string;
    readonly action: CascadeLifecycleAction;
    readonly target: CascadeBindingTarget;
    readonly actor: {
      readonly actorId: string;
      readonly requestId: string;
    };
  }): Promise<CascadeExecutionOutcome> {
    const key = this.config.get<string>('FLEET_OPERATION_SUBMISSION_KEY');
    if (this.config.get<boolean>('FLEET_UNLINK_API_ENABLED') !== true || !key) {
      return {
        status: 'PENDING',
        operationId: input.operationId,
        stage: 'RECONCILE_HOLD',
      };
    }

    const waitMs =
      this.config.get<number>('CASCADE_SYNC_WAIT_MS') ?? DEFAULT_SYNC_WAIT_MS;
    const client = this.restate
      .getIngress()
      .objectClient<AssetLifecycleCascadeSubmissionContract>(
        { name: ASSET_LIFECYCLE_CASCADE_SUBMISSION_NAME },
        input.operationId,
      );
    const signed = signCascadeSubmission(
      {
        action: 'submit',
        operationId: input.operationId,
        issuedAt: Date.now(),
        nodeId: input.nodeId,
        lifecycleAction: input.action,
        target: input.target,
        actor: input.actor,
      },
      key,
    );

    try {
      const outcome = await withTimeout(
        Promise.resolve(client.submit(signed)),
        waitMs,
      );
      if (outcome !== null) return outcome;
    } catch {
      // Fall through to journal stage lookup so Restate retries/holds map accurately.
    }

    const persisted = await this.executor.loadOperation(input.operationId);
    if (persisted?.stage === 'COMPLETE') {
      return persisted.outcome === 'ABORT'
        ? {
            status: 'ABORTED',
            rejectionCode: persisted.rejectionCode ?? 'ASSET_MUTATION_ABORTED',
          }
        : { status: 'COMPLETED' };
    }
    return {
      status: 'PENDING',
      operationId: input.operationId,
      stage:
        persisted?.stage === 'RECONCILE_HOLD'
          ? 'RECONCILE_HOLD'
          : 'PENDING_CASCADE',
    };
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ms);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

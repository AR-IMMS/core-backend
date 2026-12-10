import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RestateClient } from '@platform/orchestration';
import type {
  FleetOperationPort,
  SubmitUnlinkInput,
  FleetOperationView,
} from '../../application/operations/fleet-operation.port';
import { FleetUnavailableError } from '../../application/ports/fleet/fleet-errors';
import {
  FLEET_OPERATION_SUBMISSION_NAME,
  type FleetOperationSubmissionContract,
} from '../../presentation/restate/fleet-operation-submission.service';
import {
  signSubmission,
  type SubmissionMessage,
} from '../../presentation/restate/operation-submission-auth';

/** Calls only the authenticated submission bridge; private Workflow is never exposed. */
@Injectable()
export class RestateFleetOperationAdapter implements FleetOperationPort {
  constructor(
    private readonly restate: RestateClient,
    private readonly config: ConfigService,
  ) {}
  async submit(input: SubmitUnlinkInput): Promise<FleetOperationView> {
    if (this.config.get<boolean>('FLEET_UNLINK_API_ENABLED') !== true)
      throw new FleetUnavailableError(false);
    const result = await this.call({
      action: 'submit',
      operationId: input.operationId,
      bindingId: input.bindingId,
      nodeId: input.nodeId,
      actor: {
        actorId: input.actor.actorId,
        requestId: input.actor.requestId,
      },
      issuedAt: Date.now(),
    });
    if (!result) throw new FleetUnavailableError(true);
    return result;
  }
  getStatus(operationId: string) {
    return this.call({ action: 'status', operationId, issuedAt: Date.now() });
  }
  private async call(
    message: SubmissionMessage,
  ): Promise<FleetOperationView | null> {
    const key = this.config.get<string>('FLEET_OPERATION_SUBMISSION_KEY');
    if (!key) throw new FleetUnavailableError(false);
    try {
      const client = this.restate
        .getIngress()
        .objectClient<FleetOperationSubmissionContract>(
          { name: FLEET_OPERATION_SUBMISSION_NAME },
          message.operationId,
        );
      const signed = signSubmission(message, key);
      return await (message.action === 'submit'
        ? client.submit(signed)
        : client.status(signed));
    } catch {
      throw new FleetUnavailableError(message.action === 'submit');
    }
  }
}

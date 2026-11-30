import type { UnitOfWorkPort } from '@platform/events';
import type { BindingProjectionPort } from '../binding/binding-projection.port';
import type { EnrollmentOperationPort } from '../enrollment/enrollment-operation.port';
import {
  FleetConflictError,
  FleetNotFoundError,
} from '../ports/fleet/fleet-errors';
import type {
  PrepareUnlinkInput,
  PreparedUnlinkTarget,
} from './agent-unlink.types';
import { bindingIdentity, classifyUnlinkTarget } from './unlink-target';

/** Read and validate an immutable Core business target without mutating Fleet. */
export class PrepareAgentUnlinkUseCase {
  constructor(
    private readonly bindings: BindingProjectionPort,
    private readonly operations: EnrollmentOperationPort,
    private readonly unitOfWork: UnitOfWorkPort,
  ) {}

  execute(input: PrepareUnlinkInput): Promise<PreparedUnlinkTarget> {
    if (
      !input.operationId.trim() ||
      input.operationId.trim() !== input.operationId
    ) {
      throw new FleetConflictError('FLEET_UNLINK_INVALID_OPERATION');
    }
    return this.unitOfWork.run<PreparedUnlinkTarget>(async (context) => {
      const binding = await this.bindings.findByBindingId(
        input.bindingId,
        context,
      );
      if (!binding || binding.nodeId !== input.nodeId)
        throw new FleetNotFoundError();
      const target = bindingIdentity(binding);
      const enrollment = await this.operations.findByInvitationId(
        target.invitationId,
        context,
      );
      if (!enrollment)
        throw new FleetConflictError('FLEET_UNLINK_ENROLLMENT_MISSING');
      const prepared = {
        operationId: input.operationId,
        enrollmentOperationId: enrollment.operationId,
        target,
      };
      const state = classifyUnlinkTarget(binding, enrollment, prepared);
      return state === 'FINALIZED'
        ? { ...prepared, alreadyFinalized: true }
        : prepared;
    });
  }
}

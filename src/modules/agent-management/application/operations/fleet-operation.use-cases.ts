import type { FleetActorContext } from '../ports/fleet/fleet.types';
import type { FleetBindingReadPort } from '../queries/fleet-read.port';
import type { PrepareAgentUnlinkUseCase } from '../unlink/prepare-agent-unlink.use-case';
import { unlinkOperationId } from '../unlink/unlink-operation-id';
import {
  FleetConflictError,
  FleetNotFoundError,
  FleetProtocolError,
} from '../ports/fleet/fleet-errors';
import type {
  FleetOperationPort,
  FleetOperationView,
} from './fleet-operation.port';

/** Authenticated callers use immutable binding targets, never client-supplied generations. */
export class RequestAgentUnlinkUseCase {
  constructor(
    private readonly bindings: FleetBindingReadPort,
    private readonly prepare: PrepareAgentUnlinkUseCase,
    private readonly operations: FleetOperationPort,
  ) {}
  async execute(bindingId: string, actor: FleetActorContext) {
    const binding = await this.bindings.get(bindingId);
    if (!binding) throw new FleetNotFoundError();
    const operationId = unlinkOperationId(bindingId);
    const existing = await this.operations.getStatus(operationId);
    if (existing) {
      if (
        existing.bindingId !== bindingId ||
        existing.nodeId !== binding.nodeId ||
        existing.operationId !== operationId
      )
        throw new FleetProtocolError();
      return existing;
    }
    const prepared = await this.prepare.execute({
      bindingId,
      nodeId: binding.nodeId,
      operationId,
    });
    if (prepared.alreadyFinalized) {
      const retained = await this.operations.getStatus(operationId);
      if (
        retained &&
        retained.operationId === operationId &&
        retained.bindingId === bindingId &&
        retained.nodeId === binding.nodeId
      )
        return retained;
      throw new FleetConflictError('FLEET_UNLINK_HISTORY_UNCONFIRMED');
    }
    const result = await this.operations.submit({
      operationId,
      bindingId,
      nodeId: binding.nodeId,
      actor,
    });
    if (
      result.operationId !== operationId ||
      result.bindingId !== bindingId ||
      result.nodeId !== binding.nodeId
    )
      throw new FleetProtocolError();
    return result;
  }
}
export class GetFleetOperationUseCase {
  constructor(
    private readonly operations: FleetOperationPort,
    private readonly bindings: FleetBindingReadPort,
  ) {}
  async execute(id: string) {
    const value = await this.operations.getStatus(id);
    if (!value) throw new FleetNotFoundError();
    const binding = await this.bindings.get(value.bindingId);
    if (
      !binding ||
      binding.nodeId !== value.nodeId ||
      value.operationId !== id ||
      unlinkOperationId(value.bindingId) !== id
    )
      throw new FleetProtocolError();
    return value;
  }
}
export function operationView(value: FleetOperationView) {
  return {
    operation_id: value.operationId,
    type: 'AGENT_UNLINK',
    target: { type: 'ASSET_ASSOCIATION', id: value.bindingId },
    status: value.status,
    requested_at: value.requestedAt,
    completed_at: value.completedAt,
    error: value.failureCode ? { code: value.failureCode } : null,
  };
}

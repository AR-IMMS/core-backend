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
  FleetOperationsPort,
  RestartOperationResult,
} from '../ports/fleet/fleet-operations.port';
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
    private readonly fleetOperations?: FleetOperationsPort,
  ) {}
  async execute(
    id: string,
    actor: FleetActorContext = { actorId: 'system-read', requestId: '' },
  ): Promise<
    | { readonly kind: 'UNLINK'; readonly unlink: FleetOperationView }
    | { readonly kind: 'RESTART'; readonly restart: RestartOperationResult }
  > {
    const value = /^[a-f0-9]{64}$/.test(id)
      ? await this.operations.getStatus(id)
      : null;
    if (value) {
      const binding = await this.bindings.get(value.bindingId);
      if (
        !binding ||
        binding.nodeId !== value.nodeId ||
        value.operationId !== id ||
        unlinkOperationId(value.bindingId) !== id
      )
        throw new FleetProtocolError();
      return { kind: 'UNLINK', unlink: value };
    }
    if (this.fleetOperations) {
      const restart = await this.fleetOperations.getRestartOperation(id, actor);
      return { kind: 'RESTART', restart };
    }
    throw new FleetNotFoundError();
  }
}
export function operationView(
  result:
    | FleetOperationView
    | { readonly kind: 'UNLINK'; readonly unlink: FleetOperationView }
    | { readonly kind: 'RESTART'; readonly restart: RestartOperationResult },
) {
  if ('kind' in result) {
    if (result.kind === 'RESTART') {
      const r = result.restart;
      return {
        operation_id: r.operation_id,
        type: 'COLLECTOR_RESTART',
        agent_id: r.agent_id,
        target: { type: 'AGENT', id: r.agent_id },
        status: r.status,
        previous_start_time: r.previous_start_time_unix_nano,
        new_start_time: r.new_start_time_unix_nano,
        requested_at: r.requested_at,
        completed_at: r.verified_at ?? null,
        error: r.last_error ? { message: r.last_error } : null,
      };
    }
    result = result.unlink;
  }
  return {
    operation_id: result.operationId,
    type: 'AGENT_UNLINK',
    target: { type: 'ASSET_ASSOCIATION', id: result.bindingId },
    status: result.status,
    requested_at: result.requestedAt,
    completed_at: result.completedAt,
    error: result.failureCode ? { code: result.failureCode } : null,
  };
}

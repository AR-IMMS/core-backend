import type { FleetActorContext } from '../ports/fleet/fleet.types';
import type {
  FleetOperationsPort,
  RestartOperationResult,
} from '../ports/fleet/fleet-operations.port';

export class GetFleetOperationUseCase {
  constructor(private readonly fleetOperations: FleetOperationsPort) {}

  async execute(
    id: string,
    actor: FleetActorContext = { actorId: 'system-read', requestId: '' },
  ): Promise<RestartOperationResult> {
    return this.fleetOperations.getRestartOperation(id, actor);
  }
}

export function operationView(r: RestartOperationResult) {
  return {
    operation_id: r.operation_id,
    type: 'COLLECTOR_RESTART' as const,
    agent_id: r.agent_id,
    target: { type: 'AGENT' as const, id: r.agent_id },
    status: r.status,
    previous_start_time: r.previous_start_time_unix_nano,
    new_start_time: r.new_start_time_unix_nano,
    requested_at: r.requested_at,
    completed_at: r.verified_at ?? null,
    error: r.last_error ? { message: r.last_error } : null,
  };
}

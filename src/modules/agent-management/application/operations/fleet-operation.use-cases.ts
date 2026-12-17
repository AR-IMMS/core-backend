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
  const type =
    r.operation_type === 'BINARY_UPGRADE'
      ? ('BINARY_UPGRADE' as const)
      : ('COLLECTOR_RESTART' as const);
  return {
    operation_id: r.operation_id,
    type,
    agent_id: r.agent_id,
    target: { type: 'AGENT' as const, id: r.agent_id },
    status: r.status,
    previous_start_time: r.previous_start_time_unix_nano,
    new_start_time: r.new_start_time_unix_nano,
    requested_at: r.requested_at,
    completed_at: r.verified_at ?? null,
    error: r.last_error ? { message: r.last_error } : null,
    ...(type === 'BINARY_UPGRADE'
      ? {
          upgrade: {
            package_name: r.package_name ?? 'ar-imms-otelcol',
            ...(r.previous_version
              ? { previous_version: r.previous_version }
              : {}),
            target_version: r.target_version ?? '',
            ...(r.new_version ? { new_version: r.new_version } : {}),
            ...(r.package_status ? { package_status: r.package_status } : {}),
            rolled_back: r.rolled_back ?? false,
          },
        }
      : {}),
  };
}

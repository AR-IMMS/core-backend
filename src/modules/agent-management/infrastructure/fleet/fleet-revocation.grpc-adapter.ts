import type { RevokeAgentResponse } from '@/generated/arimms/fleet/v1/fleet';
import type { FleetRevocationPort } from '../../application/ports/fleet/fleet-revocation.port';
import type { FleetActorContext } from '../../application/ports/fleet/fleet.types';
import { FleetGrpcClient } from './fleet-grpc-client';

export class FleetRevocationGrpcAdapter implements FleetRevocationPort {
  constructor(private readonly client: FleetGrpcClient) {}

  async revokeAgent(input: {
    readonly agentId?: string;
    readonly enrollmentId?: string;
    readonly nodeId?: string;
    readonly reason?: string;
    readonly actor: FleetActorContext;
    readonly timeoutMs?: number;
    readonly retryable?: boolean;
  }): Promise<void> {
    await this.client.invoke<RevokeAgentResponse>(
      (stub, metadata, options, cb) =>
        stub.revokeAgent(
          {
            agentId: input.agentId ?? '',
            enrollmentId: input.enrollmentId ?? '',
            nodeId: input.nodeId ?? '',
            reason: input.reason ?? '',
          },
          metadata,
          options,
          cb,
        ),
      {
        actor: input.actor,
        readOnly: false,
        retryable: input.retryable ?? true,
        ...(input.timeoutMs !== undefined
          ? { timeoutMs: input.timeoutMs }
          : {}),
      },
    );
  }
}

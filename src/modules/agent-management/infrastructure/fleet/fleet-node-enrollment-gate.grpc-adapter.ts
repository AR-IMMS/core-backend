import {
  GateState,
  type CloseEnrollmentGateResponse,
  type CompleteEnrollmentGateResponse,
} from '@/generated/arimms/fleet/v1/fleet';
import { FleetProtocolError } from '../../application/ports/fleet/fleet-errors';
import type { FleetNodeEnrollmentGatePort } from '../../application/ports/fleet/fleet-node-enrollment-gate.port';
import type {
  FleetActorContext,
  FleetEnrollmentGate,
} from '../../application/ports/fleet/fleet.types';
import { FleetGrpcClient } from './fleet-grpc-client';
import {
  assertBoundedId,
  assertCanonicalUuid,
  assertUuidV4,
  mapGateState,
  parseSafeGateVersion,
} from './fleet-grpc-validation';

export class FleetNodeEnrollmentGateGrpcAdapter implements FleetNodeEnrollmentGatePort {
  constructor(private readonly client: FleetGrpcClient) {}

  async closeEnrollmentGate(input: {
    readonly nodeId: string;
    readonly operationId: string;
    readonly actor: FleetActorContext;
  }): Promise<FleetEnrollmentGate> {
    const res = await this.client.invoke<CloseEnrollmentGateResponse>(
      (stub, metadata, options, cb) =>
        stub.closeEnrollmentGate(
          {
            nodeId: input.nodeId,
            operationId: input.operationId,
          },
          metadata,
          options,
          cb,
        ),
      { actor: input.actor, readOnly: false, retryable: true },
    );

    const nodeId = assertBoundedId(res.nodeId);
    const operationId = assertBoundedId(res.operationId);
    if (nodeId !== input.nodeId || operationId !== input.operationId) {
      throw new FleetProtocolError();
    }
    const version = parseSafeGateVersion(res.gateVersion);
    const previousState = mapGateState(res.previousState);
    const activeBinding = res.activeEnrollment
      ? {
          installationId: assertCanonicalUuid(res.activeEnrollment.agentId),
          bindingId: assertUuidV4(res.activeEnrollment.enrollmentId),
        }
      : null;

    return {
      nodeId,
      operationId,
      version,
      previousState,
      activeBinding,
    };
  }

  async completeEnrollmentGate(input: {
    readonly gate: FleetEnrollmentGate;
    readonly state: 'OPEN' | 'CLOSED';
    readonly actor: FleetActorContext;
  }): Promise<void> {
    const state =
      input.state === 'OPEN'
        ? GateState.GATE_STATE_OPEN
        : GateState.GATE_STATE_CLOSED;
    await this.client.invoke<CompleteEnrollmentGateResponse>(
      (stub, metadata, options, cb) =>
        stub.completeEnrollmentGate(
          {
            nodeId: input.gate.nodeId,
            operationId: input.gate.operationId,
            gateVersion: String(input.gate.version),
            state,
          },
          metadata,
          options,
          cb,
        ),
      { actor: input.actor, readOnly: false, retryable: true },
    );
  }
}

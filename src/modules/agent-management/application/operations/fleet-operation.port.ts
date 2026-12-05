import type { FleetActorContext } from '../ports/fleet/fleet.types';
export type FleetOperationStatus =
  'ACCEPTED' | 'RUNNING' | 'COMPLETED' | 'REJECTED' | 'REQUIRES_ATTENTION';
export interface FleetOperationView {
  readonly operationId: string;
  readonly bindingId: string;
  readonly nodeId: string;
  readonly status: FleetOperationStatus;
  readonly requestedAt: string;
  readonly completedAt: string | null;
  readonly failureCode: string | null;
}
export interface SubmitUnlinkInput {
  readonly operationId: string;
  readonly bindingId: string;
  readonly nodeId: string;
  readonly actor: FleetActorContext;
}
export interface FleetOperationPort {
  submit(input: SubmitUnlinkInput): Promise<FleetOperationView>;
  getStatus(operationId: string): Promise<FleetOperationView | null>;
}
export const FLEET_OPERATION_PORT = Symbol('FLEET_OPERATION_PORT');

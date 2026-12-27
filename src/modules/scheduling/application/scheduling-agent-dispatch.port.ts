import type {
  SchedulingProposalDispatchV1,
  SchedulingScanDispatchV1,
} from '../contracts';

export class SchedulingAgentDispatchTerminalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SchedulingAgentDispatchTerminalError';
  }
}

export interface SchedulingAgentDispatchPort {
  dispatchProposal(payload: SchedulingProposalDispatchV1): Promise<void>;
  dispatchScan(payload: SchedulingScanDispatchV1): Promise<void>;
}

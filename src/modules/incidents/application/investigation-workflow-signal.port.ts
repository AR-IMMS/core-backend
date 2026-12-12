export const INVESTIGATION_WORKFLOW_SIGNAL_PORT = Symbol(
  'INVESTIGATION_WORKFLOW_SIGNAL_PORT',
);

export interface InvestigationWorkflowSignalPort {
  submitInvestigation(input: {
    readonly investigationId: string;
    readonly incidentId: string;
  }): Promise<void>;

  reportReceived(input: {
    readonly investigationId: string;
    readonly incidentId: string;
  }): Promise<void>;
}

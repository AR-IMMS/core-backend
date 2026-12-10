export interface NodeEligibilityPort {
  getEligibility(nodeId: string): Promise<{
    readonly exists: boolean;
    readonly active: boolean;
    readonly hasActivePlacement: boolean;
    readonly lifecycleState?: 'ACTIVE' | 'MAINTENANCE' | 'RETIRED' | null;
  }>;
}

export const NODE_ELIGIBILITY_PORT = Symbol('NODE_ELIGIBILITY_PORT');

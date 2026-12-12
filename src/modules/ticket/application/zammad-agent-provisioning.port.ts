export interface EnsureZammadAgentInput {
  readonly email: string;
  readonly username: string;
  readonly displayName: string | null;
}

export interface EnsureZammadAgentResult {
  readonly zammadUserId: number;
  readonly created: boolean;
}

export class ZammadAgentProvisioningError extends Error {
  constructor(
    readonly code:
      | 'INVALID_INPUT'
      | 'EXCLUDED_USER'
      | 'UPSTREAM_UNAVAILABLE'
      | 'INVALID_UPSTREAM_RESPONSE',
  ) {
    super(`Zammad agent provisioning failed: ${code}`);
  }
}

/** Idempotent Zammad Agent lookup/creation and group-access lifecycle adapter. */
export interface ZammadAgentProvisioningPort {
  ensureEligibleAgent(
    input: EnsureZammadAgentInput,
  ): Promise<EnsureZammadAgentResult>;
  revokeGroupAccess(zammadUserId: number): Promise<void>;
}

export const ZAMMAD_AGENT_PROVISIONING_PORT = Symbol(
  'ZAMMAD_AGENT_PROVISIONING_PORT',
);

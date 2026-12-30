export interface OidcPkceStateRecord {
  readonly providerId: string;
  readonly codeVerifier: string;
  readonly nonce: string;
  readonly expiresAt: Date;
}

export const IAM_OIDC_PKCE_STATE_STORE = Symbol('IAM_OIDC_PKCE_STATE_STORE');

/** Stores single-use OIDC PKCE state safely across multiple replicas. */
export interface OidcPkceStateStorePort {
  save(state: string, record: OidcPkceStateRecord): Promise<void>;
  consume(state: string, now: Date): Promise<OidcPkceStateRecord | null>;
}

/** Single-process fallback for isolated unit tests. */
export class InMemoryOidcPkceStateStore implements OidcPkceStateStorePort {
  private readonly items = new Map<string, OidcPkceStateRecord>();

  save(state: string, record: OidcPkceStateRecord): Promise<void> {
    this.items.set(state, record);
    return Promise.resolve();
  }

  consume(state: string, now: Date): Promise<OidcPkceStateRecord | null> {
    const existing = this.items.get(state);
    this.items.delete(state);
    if (!existing || existing.expiresAt.getTime() <= now.getTime()) {
      return Promise.resolve(null);
    }
    return Promise.resolve(existing);
  }
}

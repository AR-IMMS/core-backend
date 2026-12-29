import type { Model } from 'mongoose';
import type {
  OidcPkceStateRecord,
  OidcPkceStateStorePort,
} from '../../application/ports/oidc-pkce-state-store.port';
import type { IamOidcPkceStateEntry } from './oidc-pkce-state.schema';

/** Atomic multi-replica OIDC PKCE state store backed by MongoDB TTL. */
export class MongoOidcPkceStateStore implements OidcPkceStateStorePort {
  constructor(private readonly model: Model<IamOidcPkceStateEntry>) {}

  async save(state: string, record: OidcPkceStateRecord): Promise<void> {
    await this.model.create({
      _id: state,
      providerId: record.providerId,
      codeVerifier: record.codeVerifier,
      nonce: record.nonce,
      expiresAt: record.expiresAt,
    });
  }

  async consume(state: string, now: Date): Promise<OidcPkceStateRecord | null> {
    const doc = await this.model
      .findOneAndDelete({
        _id: state,
        expiresAt: { $gt: now },
      })
      .lean<IamOidcPkceStateEntry>()
      .exec();
    if (!doc) {
      return null;
    }
    return {
      providerId: doc.providerId,
      codeVerifier: doc.codeVerifier,
      nonce: doc.nonce,
      expiresAt: new Date(doc.expiresAt),
    };
  }
}

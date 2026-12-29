import type { Model } from 'mongoose';
import type { IamAuthRateLimitEntry } from '../auth-rate-limit.schema';
import type { IamOidcPkceStateEntry } from '../oidc-pkce-state.schema';
import { MongoOidcPkceStateStore } from '../mongo-oidc-pkce-state.store';
import { MongoAuthRateLimiter } from '../../rate-limit/mongo-auth-rate-limiter';

describe('MongoOidcPkceStateStore', () => {
  it('saves and atomically consumes unexpired state once', async () => {
    const docs = new Map<string, IamOidcPkceStateEntry>();
    const model = {
      create: jest.fn((doc: IamOidcPkceStateEntry) => {
        docs.set(doc._id, doc);
        return Promise.resolve(doc);
      }),
      findOneAndDelete: jest.fn(
        (filter: { _id: string; expiresAt: { $gt: Date } }) => ({
          lean: () => ({
            exec: () => {
              const found = docs.get(filter._id);
              if (!found || found.expiresAt <= filter.expiresAt.$gt) {
                return Promise.resolve(null);
              }
              docs.delete(filter._id);
              return Promise.resolve(found);
            },
          }),
        }),
      ),
    } as unknown as Model<IamOidcPkceStateEntry>;

    const store = new MongoOidcPkceStateStore(model);
    const now = new Date('2026-12-28T00:00:00.000Z');
    await store.save('state-1', {
      providerId: 'keycloak',
      codeVerifier: 'ver-1',
      nonce: 'n-1',
      expiresAt: new Date(now.getTime() + 60_000),
    });

    const first = await store.consume('state-1', now);
    expect(first?.providerId).toBe('keycloak');
    const replay = await store.consume('state-1', now);
    expect(replay).toBeNull();
  });
});

describe('MongoAuthRateLimiter', () => {
  it('increments fixed window counters atomically and blocks beyond limit', async () => {
    const counts = new Map<string, number>();
    const model = {
      findOneAndUpdate: jest.fn((filter: { _id: string }) => ({
        lean: () => ({
          exec: () => {
            const next = (counts.get(filter._id) ?? 0) + 1;
            counts.set(filter._id, next);
            return Promise.resolve({
              _id: filter._id,
              count: next,
              expiresAt: new Date(),
            });
          },
        }),
      })),
    } as unknown as Model<IamAuthRateLimitEntry>;

    const limiter = new MongoAuthRateLimiter(model, () => 1_700_000_000_000);
    expect((await limiter.consume('login:ip1', 2, 60)).allowed).toBe(true);
    expect((await limiter.consume('login:ip1', 2, 60)).allowed).toBe(true);
    expect((await limiter.consume('login:ip1', 2, 60)).allowed).toBe(false);
  });
});

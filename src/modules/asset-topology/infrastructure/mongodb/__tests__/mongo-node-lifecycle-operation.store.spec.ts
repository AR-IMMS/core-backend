import { MongoNodeLifecycleOperationStore } from '../mongo-node-lifecycle-operation.store';
import type { AssetMongoCollection } from '../asset-mongo.types';

class FakeCollection implements AssetMongoCollection {
  readonly documents: Record<string, unknown>[] = [];
  lastSession: unknown;
  createIndex(): Promise<string> {
    return Promise.resolve('index');
  }
  dropIndex(): Promise<unknown> {
    return Promise.resolve({});
  }
  insertOne(document: Readonly<Record<string, unknown>>): Promise<unknown> {
    const duplicate = this.documents.some(
      (current) =>
        current['operationId'] === document['operationId'] ||
        (typeof document['idempotencyHash'] === 'string' &&
          current['idempotencyHash'] === document['idempotencyHash']) ||
        (current['nodeId'] === document['nodeId'] &&
          current['stage'] !== 'COMPLETE'),
    );
    if (duplicate)
      return Promise.reject(
        Object.assign(new Error('duplicate key'), { code: 11000 }),
      );
    this.documents.push({ ...document });
    return Promise.resolve({});
  }
  findOne(
    filter: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown> | null> {
    return Promise.resolve(
      this.documents.find((document) => matches(document, filter)) ?? null,
    );
  }
  updateOne(
    filter: Readonly<Record<string, unknown>>,
    update: Readonly<Record<string, unknown>>,
    options?: { readonly session?: never },
  ): Promise<{ matchedCount: number }> {
    this.lastSession = options?.session;
    const document = this.documents.find((item) => matches(item, filter));
    if (!document) return Promise.resolve({ matchedCount: 0 });
    Object.assign(document, update['$set']);
    return Promise.resolve({ matchedCount: 1 });
  }
  updateMany(): Promise<{ matchedCount: number; modifiedCount: number }> {
    return Promise.resolve({ matchedCount: 0, modifiedCount: 0 });
  }
  find(filter: Readonly<Record<string, unknown>>) {
    return {
      toArray: () =>
        Promise.resolve(this.documents.filter((item) => matches(item, filter))),
      sort: (sort: Readonly<Record<string, 1 | -1>>) => ({
        limit: (count: number) => ({
          toArray: () => {
            const rows = this.documents.filter((item) => matches(item, filter));
            rows.sort((left, right) => {
              for (const [key, direction] of Object.entries(sort)) {
                const leftValue = left[key];
                const rightValue = right[key];
                const comparison =
                  leftValue instanceof Date && rightValue instanceof Date
                    ? leftValue.getTime() - rightValue.getTime()
                    : String(leftValue).localeCompare(String(rightValue));
                if (comparison !== 0) return comparison * direction;
              }
              return 0;
            });
            return Promise.resolve(rows.slice(0, count));
          },
        }),
      }),
    };
  }
}

function matches(
  document: Record<string, unknown>,
  filter: Readonly<Record<string, unknown>>,
): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === '$or')
      return (expected as Readonly<Record<string, unknown>>[]).some((clause) =>
        matches(document, clause),
      );
    const actual = document[key];
    if (expected && typeof expected === 'object' && '$ne' in expected)
      return actual !== expected['$ne'];
    if (expected && typeof expected === 'object' && '$in' in expected)
      return (expected['$in'] as unknown[]).includes(actual);
    if (expected && typeof expected === 'object' && '$gt' in expected) {
      const value = expected['$gt'];
      return actual instanceof Date && value instanceof Date
        ? actual > value
        : String(actual) > String(value);
    }
    return actual === expected;
  });
}

describe('MongoNodeLifecycleOperationStore', () => {
  const collection = new FakeCollection();
  let store: MongoNodeLifecycleOperationStore;
  const now = new Date('2026-11-22T12:00:00Z');
  beforeEach(() => {
    collection.documents.length = 0;
    store = new MongoNodeLifecycleOperationStore({
      db: { collection: () => collection },
    } as never);
  });

  const begin = (overrides: Record<string, unknown> = {}) =>
    store.begin({
      operationId: 'op-1',
      nodeId: 'node-1',
      action: 'UNMAP',
      actor: { type: 'user', id: 'admin-1' },
      idempotencyHash: null,
      fingerprint: 'fingerprint-1',
      now,
      ...overrides,
    } as never);

  it('reuses the one pending no-key operation for the same actor and intent', async () => {
    const first = await begin();
    const retry = await begin({ operationId: 'op-2' });
    expect(first.created).toBe(true);
    expect(retry.created).toBe(false);
    expect(retry.operation.operationId).toBe('op-1');
  });

  it('restores persisted UNRETIRE operations for durable retry', async () => {
    await begin({ action: 'UNRETIRE' });

    await expect(store.findById('op-1')).resolves.toMatchObject({
      operationId: 'op-1',
      action: 'UNRETIRE',
      stage: 'GATE_CLOSE_PENDING',
    });
  });

  it('filters by stage and node, sorts stably, and reports whether another page exists', async () => {
    collection.documents.push(
      ...[
        ['op-b', 'node-1', 'CORE_CHANGE_PENDING', '2026-11-22T12:00:02Z'],
        ['op-a', 'node-1', 'CORE_CHANGE_PENDING', '2026-11-22T12:00:01Z'],
        ['op-c', 'node-1', 'CORE_CHANGE_PENDING', '2026-11-22T12:00:03Z'],
        ['op-other', 'node-2', 'CORE_CHANGE_PENDING', '2026-11-22T12:00:00Z'],
        ['op-complete', 'node-1', 'COMPLETE', '2026-11-22T12:00:00Z'],
      ].map(([operationId, nodeId, stage, createdAt]) => ({
        operationId,
        nodeId,
        action: 'UNMAP',
        actorId: 'admin-1',
        idempotencyHash: null,
        fingerprint: 'fingerprint',
        stage,
        createdAt: new Date(createdAt),
        updatedAt: new Date(createdAt),
      })),
    );

    await expect(
      store.findPending({
        limit: 2,
        stage: 'CORE_CHANGE_PENDING',
        nodeId: 'node-1',
      }),
    ).resolves.toMatchObject({
      items: [{ operationId: 'op-a' }, { operationId: 'op-b' }],
      hasMore: true,
    });
  });

  it('continues after the last createdAt and operationId cursor without duplicates', async () => {
    collection.documents.push(
      ...['op-a', 'op-b', 'op-c'].map((operationId) => ({
        operationId,
        nodeId: 'node-1',
        action: 'UNMAP',
        actorId: 'admin-1',
        idempotencyHash: null,
        fingerprint: 'fingerprint',
        stage: 'GATE_CLOSE_PENDING',
        createdAt: now,
        updatedAt: now,
      })),
    );

    await expect(
      store.findPending({
        limit: 2,
        after: { createdAt: now, operationId: 'op-a' },
      }),
    ).resolves.toMatchObject({
      items: [{ operationId: 'op-b' }, { operationId: 'op-c' }],
      hasMore: false,
    });
  });

  it('converges concurrent no-key requests on one pending Node operation', async () => {
    const [left, right] = await Promise.all([
      begin({ operationId: 'op-left' }),
      begin({ operationId: 'op-right' }),
    ]);
    expect(collection.documents).toHaveLength(1);
    expect(left.operation.operationId).toBe(right.operation.operationId);
    expect([left.created, right.created].filter(Boolean)).toHaveLength(1);
  });

  it('rejects one idempotency key reused with another actor or intent', async () => {
    await begin({ idempotencyHash: 'same-key-hash' });
    await expect(
      begin({
        idempotencyHash: 'same-key-hash',
        fingerprint: 'different-intent',
      }),
    ).rejects.toMatchObject({ code: 'NODE_LIFECYCLE_IDEMPOTENCY_CONFLICT' });
  });

  it('stores the committed outcome using the caller transaction session', async () => {
    await begin();
    const gate = {
      nodeId: 'node-1',
      operationId: 'op-1',
      version: 2,
      previousState: 'OPEN' as const,
      activeBinding: null,
    };
    await store.recordGate('op-1', gate, now);
    const session = {} as never;
    await store.recordOutcome(
      { operationId: 'op-1', outcome: 'COMMIT', now },
      session,
    );
    expect(collection.lastSession).toBe(session);
    await expect(store.findById('op-1')).resolves.toMatchObject({
      stage: 'COMMIT_PENDING_GATE_FINALIZE',
      outcome: 'COMMIT',
      gate,
    });
  });
});

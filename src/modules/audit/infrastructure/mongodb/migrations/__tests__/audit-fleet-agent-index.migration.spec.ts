import { FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR } from '@modules/agent-management/contracts';
import { AUDIT_RECORD_COLLECTION } from '../../audit-record.schema';
import { AUDIT_FLEET_AGENT_INDEX_MIGRATION } from '../audit-fleet-agent-index.migration';

describe('Audit Fleet agent index migration', () => {
  it('creates the partial compound index for Fleet agent lifecycle lookups', async () => {
    const indexes: Array<{
      collection: string;
      keys: object;
      options: object;
    }> = [];
    const connection = {
      collection: (collection: string) => ({
        createIndex: jest.fn((keys: object, options: object) => {
          indexes.push({ collection, keys, options });
          return Promise.resolve('index');
        }),
      }),
    };

    await AUDIT_FLEET_AGENT_INDEX_MIGRATION.up(connection as never);

    expect(indexes).toEqual([
      {
        collection: AUDIT_RECORD_COLLECTION,
        keys: { 'changes.after': 1, occurredAt: -1, eventId: -1 },
        options: {
          name: 'ix_audit_record_fleet_agent_time',
          partialFilterExpression: {
            producer: FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.producer,
            'resource.type': FLEET_AGENT_LIFECYCLE_AUDIT_SELECTOR.resourceType,
          },
        },
      },
    ]);
  });
});

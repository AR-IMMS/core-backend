import type { OutboxWriterPort, UnitOfWorkPort } from '@platform/events';
import { FleetAuditEmitter } from '../fleet-audit-emitter';
import { FleetConfigurationService } from '../fleet-configuration.service';
import type { FleetConfigurationPort } from '../../ports/fleet/fleet-configuration.port';

describe('FleetAuditEmitter & 0-Secret-Leak Gate', () => {
  it('emits strictly allowlisted scalar/string-array AuditFactV2 records with zero YAML or secret leakage', async () => {
    const appended: unknown[] = [];
    const unitOfWork: UnitOfWorkPort = {
      run: <T>(work: (ctx: never) => Promise<T>) => work({} as never),
    };
    const outbox: OutboxWriterPort = {
      append: (fact) => {
        appended.push(fact);
        return Promise.resolve();
      },
    };
    const emitter = new FleetAuditEmitter(
      unitOfWork,
      outbox,
      () => new Date('2026-12-09T02:00:00.000Z'),
      () => 'evt-1',
    );

    const canaryValue = 'canary-audit-redaction-fixture';
    const configPort = {
      createRevision: jest.fn().mockResolvedValue({
        deduplicated: false,
        revision: {
          revision_id: 'rev-1',
          name: canaryValue,
          sha256: 'a'.repeat(64),
          raw_yaml: `headers:\n  Authorization: Bearer ${canaryValue}\n`,
          required_components: [{ kind: 'receiver', type: 'otlp' }],
          source: 'RAW_YAML',
          status: 'VALIDATED',
          description: canaryValue,
          created_by: 'user-1',
          created_at: '2026-12-09T02:00:00.000Z',
        },
      }),
    } as unknown as FleetConfigurationPort;

    const svc = new FleetConfigurationService(configPort, emitter);
    await svc.createRevision(
      { rawYaml: `receivers:\n  otlp:\n`, description: canaryValue },
      { actorId: 'user-1', actorRole: 'IT_ADMIN', requestId: 'req-1' },
    );

    expect(appended).toHaveLength(1);
    const serialized = JSON.stringify(appended[0]);
    expect(serialized).not.toContain(canaryValue);
    expect(serialized).not.toContain('Authorization');
    expect(appended[0]).toMatchObject({
      event_id: 'evt-1',
      producer: 'agent-management',
      payload: {
        actor: { type: 'user', id: 'user-1' },
        action: 'fleet.revision.created',
        changes: [
          { field: 'revision_id', after: 'rev-1' },
          { field: 'sha256', after: 'a'.repeat(64) },
          { field: 'source', after: 'RAW_YAML' },
          { field: 'component_types', after: ['receiver/otlp'] },
        ],
      },
      context: { request_id: 'req-1' },
    });
  });

  it('rejects sensitive or unexpected field names via allowlist validation', async () => {
    const emitter = new FleetAuditEmitter(
      { run: <T>(w: (c: never) => Promise<T>) => w({} as never) },
      { append: () => Promise.resolve() },
    );
    await expect(
      emitter.emit({
        actor: { actorId: 'user-1', requestId: 'req-1' },
        action: 'fleet.revision.created',
        resourceType: 'fleet.revision',
        resourceId: 'rev-1',
        changes: [{ field: 'raw-yaml!', after: 'secret' }],
      }),
    ).rejects.toThrow('Disallowed fleet audit field');
  });
});

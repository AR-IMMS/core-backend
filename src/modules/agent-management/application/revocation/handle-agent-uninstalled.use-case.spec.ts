import type {
  BusinessFactEnvelope,
  OutboxWriterPort,
  UnitOfWorkContext,
  UnitOfWorkPort,
} from '@platform/events';
import type {
  PlatformRealtimePublisherPort,
  RealtimeEventEnvelope,
} from '@platform/realtime';
import type { AssetAgentProjectionCommands } from '@modules/asset-topology/contracts';
import type { BindingProjectionPort } from '../binding/binding-projection.port';
import type { AgentBinding } from '../binding/binding.types';
import { HandleAgentUninstalledUseCase } from './handle-agent-uninstalled.use-case';

describe('HandleAgentUninstalledUseCase', () => {
  const sampleBinding: AgentBinding = {
    bindingId: 'bind-1',
    invitationId: 'inv-1',
    installationId: '11111111-1111-4111-8111-111111111111',
    fleetBindingId: '22222222-2222-4222-8222-222222222222',
    nodeId: 'node-1',
    status: 'active',
    createdAt: new Date('2026-12-28T00:00:00Z'),
  };

  function createHarness(binding: AgentBinding | null) {
    const appended: BusinessFactEnvelope[] = [];
    const cleared: Array<{ assetId: string; agentId: string }> = [];
    const published: RealtimeEventEnvelope[] = [];

    const bindings: Partial<BindingProjectionPort> = {
      findActiveByAgentId: jest.fn().mockResolvedValue(binding),
      findActiveForNode: jest.fn().mockResolvedValue(null),
      revokeActive: jest.fn().mockResolvedValue('REVOKED'),
    };
    const unitOfWork: UnitOfWorkPort = {
      run: <T>(fn: (ctx: UnitOfWorkContext) => Promise<T>) =>
        fn({} as UnitOfWorkContext),
    };
    const outbox: OutboxWriterPort = {
      append: (fact) => {
        appended.push(fact);
        return Promise.resolve();
      },
    };
    const projection = {
      setActiveAgent: jest.fn(),
      clearActiveAgent: jest.fn(
        (input: { assetId: string; agentId: string }) => {
          cleared.push(input);
          return Promise.resolve();
        },
      ),
      updateHardwareByAgentId: jest.fn(),
      updateDiscoveryByAgentId: jest.fn(),
    } as unknown as AssetAgentProjectionCommands;
    const realtime: PlatformRealtimePublisherPort = {
      publish: (event) => {
        published.push(event as unknown as RealtimeEventEnvelope);
        return Promise.resolve();
      },
    };

    const useCase = new HandleAgentUninstalledUseCase(
      bindings as BindingProjectionPort,
      unitOfWork,
      outbox,
      projection,
      realtime,
      () => new Date('2026-12-29T01:00:00Z'),
      () => 'audit-evt-1',
    );
    return { useCase, appended, cleared, published, bindings };
  }

  it('revokes binding, clears asset projection, appends audit only (no FleetAgentRevokedFact), and publishes SSE', async () => {
    const { useCase, appended, cleared, published } =
      createHarness(sampleBinding);

    const res = await useCase.execute({
      eventId:
        'uninstall:11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222',
      agentId: sampleBinding.installationId,
      enrollmentId: sampleBinding.fleetBindingId!,
      nodeId: 'node-1',
      reason: 'AGENT_UNINSTALLED',
      purge: true,
      occurredAt: '2026-12-29T01:00:00Z',
    });

    expect(res).toEqual({ revoked: true, assetId: 'node-1' });
    expect(cleared).toHaveLength(1);
    expect(cleared[0]).toMatchObject({
      assetId: 'node-1',
      agentId: sampleBinding.installationId,
    });
    // Must emit audit fact ONLY — never FleetAgentRevokedFact (prevents echo loop).
    expect(appended).toHaveLength(1);
    expect(appended[0]?.event_type).not.toBe(
      'agent-management.fleet.agent.revoked',
    );
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      topic: 'fleet.agents',
      type: 'agent.uninstalled',
      entity_id: sampleBinding.installationId,
    });
  });

  it('is idempotent when no active binding remains', async () => {
    const { useCase, appended, cleared, published } = createHarness(null);

    const res = await useCase.execute({
      eventId: 'uninstall:dup',
      agentId: sampleBinding.installationId,
      enrollmentId: sampleBinding.fleetBindingId!,
      reason: 'AGENT_UNINSTALLED',
      occurredAt: '2026-12-29T01:00:00Z',
    });

    expect(res).toEqual({ revoked: false, assetId: null });
    expect(appended).toHaveLength(0);
    expect(cleared).toHaveLength(0);
    expect(published).toHaveLength(0);
  });
});

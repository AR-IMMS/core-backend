import type { UnitOfWorkContext, UnitOfWorkPort } from '@platform/events';
import {
  FLEET_AGENT_REVOKED_EVENT_TYPE,
  FLEET_AGENT_REVOKED_EVENT_VERSION,
} from '../../../contracts';
import { FleetConflictError } from '../../ports/fleet/fleet-errors';
import { HandleEnrollmentCompletedUseCase } from '../handle-enrollment-completed.use-case';
import type { EnrollmentCompletedEvent } from '../enrollment-completed.event';

describe('HandleEnrollmentCompletedUseCase', () => {
  const ctx = {} as UnitOfWorkContext;
  const unitOfWork = {
    run: jest.fn((work: (c: UnitOfWorkContext) => Promise<unknown>) =>
      work(ctx),
    ),
  };
  const nodes = {
    getEligibility: jest.fn(),
    serializeEnrollmentEligibility: jest.fn(),
  };
  const bindings = {
    matchesActiveForNode: jest.fn(),
    hasActiveForNode: jest.fn(),
    upsert: jest.fn(),
    findByBindingId: jest.fn(),
    revoke: jest.fn(),
  };
  const outbox = { append: jest.fn() };
  const assetAgentProjection = {
    setActiveAgent: jest.fn(),
    clearActiveAgent: jest.fn(),
    updateHardwareByAgentId: jest.fn().mockResolvedValue(true),
    updateDiscoveryByAgentId: jest.fn().mockResolvedValue(true),
  };
  const event: EnrollmentCompletedEvent = {
    event_id: 'enrollment:inv-1',
    event_type: 'fleet.enrollment.completed',
    schema_version: 2,
    occurred_at: '2026-12-13T00:00:00.000Z',
    data: {
      invitation_id: 'inv-1',
      installation_id: '11111111-1111-4111-8111-111111111111',
      node_id: 'node-1',
      fleet_binding_id: '22222222-2222-4222-8222-222222222222',
    },
  };
  const useCase = new HandleEnrollmentCompletedUseCase(
    nodes,
    bindings,
    unitOfWork as unknown as UnitOfWorkPort,
    outbox,
    () => new Date('2026-12-13T00:00:00.000Z'),
    () => 'audit-bound-1',
    assetAgentProjection,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    nodes.getEligibility.mockResolvedValue({
      exists: true,
      active: true,
      hasActivePlacement: true,
      lifecycleState: 'ACTIVE',
    });
    bindings.upsert.mockResolvedValue('CREATED');
    outbox.append.mockResolvedValue(undefined);
    assetAgentProjection.setActiveAgent.mockResolvedValue(undefined);
  });

  test('upserts binding, updates asset projection, and emits audit fact on eligible node', async () => {
    await expect(useCase.executeEvent(event)).resolves.toEqual({
      outcome: 'BOUND',
    });
    expect(bindings.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        bindingId: 'fleet:inv-1',
        invitationId: 'inv-1',
        installationId: event.data.installation_id,
        nodeId: 'node-1',
        fleetBindingId: event.data.fleet_binding_id,
      }),
      ctx,
    );
    expect(assetAgentProjection.setActiveAgent).toHaveBeenCalledWith(
      {
        assetId: 'node-1',
        agentId: event.data.installation_id,
        bindingGeneration: event.data.fleet_binding_id,
      },
      ctx,
    );
    expect(outbox.append).toHaveBeenCalledTimes(1);
  });

  test('emits agent.enrolled SSE event only when binding is newly CREATED', async () => {
    const publish = jest.fn().mockResolvedValue(undefined);
    const rtUseCase = new HandleEnrollmentCompletedUseCase(
      nodes,
      bindings,
      unitOfWork as unknown as UnitOfWorkPort,
      outbox,
      () => new Date('2026-12-13T00:00:00.000Z'),
      () => 'audit-bound-1',
      assetAgentProjection,
      { publish },
    );

    await rtUseCase.executeEvent(event);
    expect(publish).toHaveBeenCalledWith({
      event_id: `agent-enrolled:inv-1:${event.data.installation_id}`,
      topic: 'fleet.agents',
      type: 'agent.enrolled',
      occurred_at: '2026-12-13T00:00:00.000Z',
      entity_id: event.data.installation_id,
      payload: {
        topic: 'fleet.agents',
        agent_id: event.data.installation_id,
        node_id: 'node-1',
        invitation_id: 'inv-1',
        enrollment_id: event.data.fleet_binding_id,
        occurred_at: '2026-12-13T00:00:00.000Z',
      },
    });

    publish.mockClear();
    bindings.upsert.mockResolvedValueOnce('EXISTING');
    await rtUseCase.executeEvent(event);
    expect(publish).not.toHaveBeenCalled();
  });

  test('returns HISTORICAL without mutating projection when binding is already revoked', async () => {
    bindings.upsert.mockResolvedValueOnce('REVOKED');
    await expect(useCase.executeEvent(event)).resolves.toEqual({
      outcome: 'HISTORICAL',
    });
    expect(assetAgentProjection.setActiveAgent).not.toHaveBeenCalled();
    expect(outbox.append).not.toHaveBeenCalled();
  });

  test('emits FleetAgentRevokedFact in outbox on zombie enrollment instead of launching workflow', async () => {
    nodes.getEligibility.mockResolvedValueOnce({
      exists: true,
      active: false,
      hasActivePlacement: false,
      lifecycleState: 'RETIRED',
    });
    await expect(useCase.executeEvent(event)).resolves.toEqual({
      outcome: 'SELF_HEAL_REVOKED',
    });
    expect(bindings.upsert).not.toHaveBeenCalled();
    expect(outbox.append).toHaveBeenCalledWith(
      expect.objectContaining({
        event_type: FLEET_AGENT_REVOKED_EVENT_TYPE,
        event_version: FLEET_AGENT_REVOKED_EVENT_VERSION,
        payload: {
          binding_id: null,
          agent_id: event.data.installation_id,
          enrollment_id: event.data.fleet_binding_id,
          node_id: 'node-1',
          reason: 'ASSET_RETIRED',
          revoked_by: 'system:enrollment-self-heal',
        },
      }),
      ctx,
    );
  });

  test('binds normally when asset is active but temporarily unmapped during rack move', async () => {
    nodes.getEligibility.mockResolvedValueOnce({
      exists: true,
      active: true,
      hasActivePlacement: false,
      lifecycleState: 'ACTIVE',
    });
    await expect(useCase.executeEvent(event)).resolves.toEqual({
      outcome: 'BOUND',
    });
    expect(bindings.upsert).toHaveBeenCalled();
    expect(assetAgentProjection.setActiveAgent).toHaveBeenCalledWith(
      {
        assetId: 'node-1',
        agentId: event.data.installation_id,
        bindingGeneration: event.data.fleet_binding_id,
      },
      ctx,
    );
  });

  test('throws FleetConflictError when binding upsert detects identity conflict', async () => {
    bindings.upsert.mockResolvedValueOnce('CONFLICT');
    await expect(useCase.executeEvent(event)).rejects.toBeInstanceOf(
      FleetConflictError,
    );
  });
});

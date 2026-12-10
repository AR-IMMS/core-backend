import type * as restate from '@restatedev/restate-sdk';
import { EnrollmentEventHandler } from '../enrollment-event.handler';
import type { EnrollmentCompletedEvent } from '../../../application/enrollment/enrollment-completed.event';

describe('EnrollmentEventHandler', () => {
  const sampleEvent: EnrollmentCompletedEvent = {
    event_id: 'evt-1',
    event_type: 'fleet.enrollment.completed',
    schema_version: 2,
    occurred_at: '2026-12-10T00:00:00Z',
    data: {
      operation_id: 'op-1',
      invitation_id: 'inv-1',
      node_id: 'node-1',
      installation_id: 'agent-1',
      fleet_binding_id: 'gen-1',
    },
  };

  it('dispatches AgentUnlinkWorkflow when SynchronizeFleetEnrollmentUseCase detects a zombie enrollment', async () => {
    const synchronize = {
      executeEvent: jest.fn().mockResolvedValue({
        outcome: 'SELF_HEAL_UNLINK_REQUIRED',
        bindingId: 'fleet:inv-1',
        nodeId: 'node-1',
        operationId: 'unlink-op-1',
      }),
    };
    const workflowRun = jest.fn();
    const workflowSendClient = jest.fn(() => ({ run: workflowRun }));
    const ctx = {
      run: <T>(_name: string, fn: () => T | Promise<T>) =>
        Promise.resolve().then(fn),
      workflowSendClient,
    } as unknown as restate.Context;

    const handler = new EnrollmentEventHandler(synchronize as never);
    const definition = handler.getDefinition() as unknown as {
      service: {
        onEnrollmentCompleted: (
          c: restate.Context,
          e: EnrollmentCompletedEvent,
        ) => Promise<unknown>;
      };
    };

    const result = await definition.service.onEnrollmentCompleted(
      ctx,
      sampleEvent,
    );

    expect(result).toEqual({
      outcome: 'SELF_HEAL_UNLINK_TRIGGERED',
      operationId: 'unlink-op-1',
    });
    expect(workflowSendClient).toHaveBeenCalledWith(
      { name: 'AgentUnlinkWorkflow' },
      'unlink-op-1',
    );
    expect(workflowRun).toHaveBeenCalledWith({
      bindingId: 'fleet:inv-1',
      nodeId: 'node-1',
      actorId: 'system:enrollment-self-heal',
      requestId: 'evt-1',
    });
  });

  it('returns BOUND without dispatching unlink when node is eligible', async () => {
    const synchronize = {
      executeEvent: jest.fn().mockResolvedValue({ outcome: 'BOUND' }),
    };
    const workflowSendClient = jest.fn();
    const ctx = {
      run: <T>(_name: string, fn: () => T | Promise<T>) =>
        Promise.resolve().then(fn),
      workflowSendClient,
    } as unknown as restate.Context;

    const handler = new EnrollmentEventHandler(synchronize as never);
    const definition = handler.getDefinition() as unknown as {
      service: {
        onEnrollmentCompleted: (
          c: restate.Context,
          e: EnrollmentCompletedEvent,
        ) => Promise<unknown>;
      };
    };

    await expect(
      definition.service.onEnrollmentCompleted(ctx, sampleEvent),
    ).resolves.toEqual({ outcome: 'BOUND' });
    expect(workflowSendClient).not.toHaveBeenCalled();
  });
});

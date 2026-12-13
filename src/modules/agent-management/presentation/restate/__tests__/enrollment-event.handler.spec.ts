import * as restate from '@restatedev/restate-sdk';
import { EnrollmentEventHandler } from '../enrollment-event.handler';
import type { EnrollmentCompletedEvent } from '../../../application/enrollment/enrollment-completed.event';
import { FleetConflictError } from '../../../application/ports/fleet/fleet-errors';

describe('EnrollmentEventHandler', () => {
  const sampleEvent: EnrollmentCompletedEvent = {
    event_id: 'enrollment:inv-1',
    event_type: 'fleet.enrollment.completed',
    schema_version: 2,
    occurred_at: '2026-12-10T00:00:00Z',
    data: {
      invitation_id: 'inv-1',
      node_id: 'node-1',
      installation_id: 'agent-1',
      fleet_binding_id: 'gen-1',
    },
  };

  it('delegates completed enrollment events to HandleEnrollmentCompletedUseCase', async () => {
    const useCase = {
      executeEvent: jest.fn().mockResolvedValue({ outcome: 'BOUND' }),
    };
    const ctx = {
      run: <T>(_name: string, fn: () => T | Promise<T>) =>
        Promise.resolve().then(fn),
    } as unknown as restate.Context;

    const handler = new EnrollmentEventHandler(useCase as never);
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
    expect(useCase.executeEvent).toHaveBeenCalledWith(sampleEvent);
  });

  it('returns SELF_HEAL_REVOKED outcome from HandleEnrollmentCompletedUseCase', async () => {
    const useCase = {
      executeEvent: jest
        .fn()
        .mockResolvedValue({ outcome: 'SELF_HEAL_REVOKED' }),
    };
    const ctx = {
      run: <T>(_name: string, fn: () => T | Promise<T>) =>
        Promise.resolve().then(fn),
    } as unknown as restate.Context;

    const handler = new EnrollmentEventHandler(useCase as never);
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
    ).resolves.toEqual({ outcome: 'SELF_HEAL_REVOKED' });
  });

  it('converts FLEET_EVENT_IDENTITY_MISMATCH into Restate TerminalError 409', async () => {
    const useCase = {
      executeEvent: jest
        .fn()
        .mockRejectedValue(
          new FleetConflictError('FLEET_EVENT_IDENTITY_MISMATCH'),
        ),
    };
    const ctx = {
      run: <T>(_name: string, fn: () => T | Promise<T>) =>
        Promise.resolve().then(fn),
    } as unknown as restate.Context;

    const handler = new EnrollmentEventHandler(useCase as never);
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
    ).rejects.toBeInstanceOf(restate.TerminalError);
  });
});

import type { MaintenanceIntent } from '../../application/lifecycle/node-lifecycle-operation.port';
import { NodeLifecycleOperationUnavailableError } from '../../application/lifecycle/node-lifecycle.errors';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A retry must recover the original source and actor, not invent attribution. */
export function parseMaintenanceIntent(
  value: unknown,
  actorId: string,
): MaintenanceIntent {
  if (!record(value) || !record(value.source) || !record(value.actor))
    throw new NodeLifecycleOperationUnavailableError();
  const { source, actor } = value;
  if (actor.id !== actorId || typeof actor.type !== 'string' || !actor.type)
    throw new NodeLifecycleOperationUnavailableError();
  const context = actor.context;
  if (
    context !== undefined &&
    (!record(context) ||
      (context.request_id !== undefined &&
        typeof context.request_id !== 'string') ||
      (context.trace_id !== undefined && typeof context.trace_id !== 'string'))
  )
    throw new NodeLifecycleOperationUnavailableError();
  const attribution = {
    id: actorId,
    type: actor.type,
    ...(record(context)
      ? {
          context: {
            ...(typeof context.request_id === 'string'
              ? { request_id: context.request_id }
              : {}),
            ...(typeof context.trace_id === 'string'
              ? { trace_id: context.trace_id }
              : {}),
          },
        }
      : {}),
  };
  if (
    source.type === 'maintenance_activity' &&
    typeof source.id === 'string' &&
    source.id
  )
    return { source: { type: source.type, id: source.id }, actor: attribution };
  if (
    source.type === 'manual' &&
    (source.ticketId === undefined || typeof source.ticketId === 'string')
  )
    return {
      source: {
        type: source.type,
        ...(source.ticketId !== undefined ? { ticketId: source.ticketId } : {}),
      },
      actor: attribution,
    };
  throw new NodeLifecycleOperationUnavailableError();
}

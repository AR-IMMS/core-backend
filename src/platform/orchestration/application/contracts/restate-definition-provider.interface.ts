import type {
  ServiceDefinition,
  VirtualObjectDefinition,
  WorkflowDefinition,
} from '@restatedev/restate-sdk';

/**
 * Native Restate definitions supported by the orchestration host.
 */
export type RestateDefinition =
  | ServiceDefinition<string, unknown>
  | VirtualObjectDefinition<string, unknown>
  | WorkflowDefinition<string, unknown>;

/**
 * Exposes a module-owned Restate definition to the platform registry.
 *
 * Implementations must construct definitions without executing
 * business operations or performing external side effects.
 */
export interface RestateDefinitionProvider {
  getDefinition(): RestateDefinition;
}

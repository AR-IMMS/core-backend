import { Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import type {
  RestateDefinition,
  RestateDefinitionProvider,
} from './contracts/restate-definition-provider.interface';
import { RESTATE_HANDLER_METADATA } from './decorators/restate-handler.decorator';

/**
 * Collects explicitly registered Restate definitions
 * during application composition.
 *
 * The registry does not manage workflow execution state.
 */
@Injectable()
export class RestateRegistry {
  private readonly definitions = new Map<string, RestateDefinition>();

  private sealed = false;

  constructor(private readonly reflector: Reflector) {}

  /**
   * Registers a decorated provider and validates
   * its native Restate definition.
   */
  register(provider: RestateDefinitionProvider): void {
    if (this.sealed) {
      throw new Error('Restate registry is sealed');
    }

    const providerType = provider.constructor;

    const decorated = this.reflector.get<boolean>(
      RESTATE_HANDLER_METADATA,
      providerType,
    );

    if (decorated !== true) {
      throw new Error(
        `Provider ${providerType.name} is missing @RestateHandler()`,
      );
    }

    if (typeof provider.getDefinition !== 'function') {
      throw new Error(
        `Provider ${providerType.name} must implement getDefinition()`,
      );
    }

    const definition = provider.getDefinition();

    if (
      !definition ||
      typeof definition.name !== 'string' ||
      definition.name.trim().length === 0
    ) {
      throw new Error(
        `Provider ${providerType.name} returned an invalid Restate definition`,
      );
    }

    if (this.definitions.has(definition.name)) {
      throw new Error(`Duplicate Restate definition: ${definition.name}`);
    }

    this.definitions.set(definition.name, definition);
  }

  /**
   * Prevents registration after composition completes.
   */
  seal(): void {
    this.sealed = true;
  }

  /**
   * Returns a snapshot of registered definitions.
   */
  getDefinitions(): readonly RestateDefinition[] {
    return Object.freeze([...this.definitions.values()]);
  }
}

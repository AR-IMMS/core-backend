import {
  Global,
  Module,
  type DynamicModule,
  type InjectionToken,
  type ModuleMetadata,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';

import type { RestateDefinitionProvider } from './application/contracts/restate-definition-provider.interface';

import { RestateRegistry } from './application/restate-registry';
import { RestateClient } from './infrastructure/restate/restate-client';
import { RestateHost } from './infrastructure/restate/restate-host';

import {
  RESTATE_CONFIG,
  createRestateConfig,
} from './infrastructure/restate/restate.config';

import { OrchestrationLifecycle } from './orchestration.lifecycle';

/**
 * Explicit registration options for module-owned
 * Restate definition providers.
 */
export interface PlatformOrchestrationModuleOptions {
  readonly imports: NonNullable<ModuleMetadata['imports']>;

  readonly handlers: readonly InjectionToken[];
}

/**
 * Integrates native Restate execution capabilities
 * into the Core application.
 */
@Global()
@Module({})
export class PlatformOrchestrationModule {
  /**
   * Registers the platform and its explicit handler allowlist.
   */
  static register(options: PlatformOrchestrationModuleOptions): DynamicModule {
    return {
      module: PlatformOrchestrationModule,

      imports: [...options.imports],

      providers: [
        {
          provide: RESTATE_CONFIG,
          useFactory: createRestateConfig,
          inject: [ConfigService],
        },

        {
          provide: RestateRegistry,

          useFactory: (
            reflector: Reflector,
            ...handlers: RestateDefinitionProvider[]
          ): RestateRegistry => {
            const registry = new RestateRegistry(reflector);

            for (const handler of handlers) {
              registry.register(handler);
            }

            registry.seal();

            return registry;
          },

          inject: [Reflector, ...options.handlers],
        },

        RestateClient,
        RestateHost,
        OrchestrationLifecycle,
      ],

      exports: [RestateClient],
    };
  }
}

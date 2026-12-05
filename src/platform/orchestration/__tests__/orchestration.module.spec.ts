import { Global, Injectable, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import * as restate from '@restatedev/restate-sdk';

import {
  PlatformOrchestrationModule,
  RestateClient,
  RestateHandler,
  type RestateDefinitionProvider,
} from '../index';

import { RestateRegistry } from '../application/restate-registry';

@Injectable()
@RestateHandler()
class TestRestateHandler implements RestateDefinitionProvider {
  getDefinition() {
    return restate.service({
      name: 'TestService',
      handlers: {
        execute: (_ctx: restate.Context, input: string) =>
          Promise.resolve(input),
      },
    });
  }
}

@Module({
  providers: [TestRestateHandler],
  exports: [TestRestateHandler],
})
class TestFeatureModule {}

@Global()
@Module({
  providers: [ConfigService],
  exports: [ConfigService],
})
class TestConfigModule {}

describe('PlatformOrchestrationModule', () => {
  const environment = {
    RESTATE_INGRESS_URL: 'http://restate:8080',
    RESTATE_HOST_ENABLED: false,
    RESTATE_HOST_ADDRESS: '127.0.0.1',
    RESTATE_HOST_PORT: 9080,
    RESTATE_SHUTDOWN_TIMEOUT_MS: 10_000,
    RESTATE_IDENTITY_KEYS: [],
    RESTATE_ALLOW_UNSIGNED_REQUESTS: false,
  };

  it('registers explicitly exported handler providers', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        TestConfigModule, // Added here
        PlatformOrchestrationModule.register({
          imports: [TestFeatureModule],
          handlers: [TestRestateHandler],
        }),
      ],
    })
      .overrideProvider(ConfigService)
      .useValue(new ConfigService(environment))
      .compile();

    try {
      await moduleRef.init();

      const registry = moduleRef.get(RestateRegistry);

      expect(registry.getDefinitions()).toHaveLength(1);

      expect(registry.getDefinitions()[0].name).toBe('TestService');

      expect(moduleRef.get(RestateClient)).toBeDefined();

      expect(() => registry.register(new TestRestateHandler())).toThrow(
        'Restate registry is sealed',
      );
    } finally {
      await moduleRef.close();
    }
  });
});

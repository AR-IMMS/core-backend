import { Reflector } from '@nestjs/core';
import * as restate from '@restatedev/restate-sdk';

import type { RestateDefinitionProvider } from '../contracts/restate-definition-provider.interface';
import { RestateHandler } from '../decorators/restate-handler.decorator';
import { RestateRegistry } from '../restate-registry';

@RestateHandler()
class TestProvider implements RestateDefinitionProvider {
  constructor(private readonly name: string) {}

  getDefinition() {
    return restate.service({
      name: this.name,
      handlers: {
        execute: (_ctx: restate.Context, input: string) =>
          Promise.resolve(input),
      },
    });
  }
}

describe('RestateRegistry', () => {
  let registry: RestateRegistry;

  beforeEach(() => {
    registry = new RestateRegistry(new Reflector());
  });

  it('registers a decorated provider', () => {
    registry.register(new TestProvider('TestService'));

    expect(registry.getDefinitions()).toHaveLength(1);

    expect(registry.getDefinitions()[0].name).toBe('TestService');
  });

  it('supports multiple unique definitions', () => {
    registry.register(new TestProvider('ServiceA'));
    registry.register(new TestProvider('ServiceB'));

    expect(registry.getDefinitions()).toHaveLength(2);
  });

  it('rejects duplicate definition names', () => {
    registry.register(new TestProvider('TestService'));

    expect(() => registry.register(new TestProvider('TestService'))).toThrow(
      'Duplicate Restate definition',
    );
  });

  it('rejects undecorated providers', () => {
    const provider: RestateDefinitionProvider = {
      getDefinition: () => new TestProvider('TestService').getDefinition(),
    };

    expect(() => registry.register(provider)).toThrow(
      'missing @RestateHandler()',
    );
  });

  it('rejects registration after sealing', () => {
    registry.seal();

    expect(() => registry.register(new TestProvider('TestService'))).toThrow(
      'Restate registry is sealed',
    );
  });

  it('preserves registered definitions after sealing', () => {
    registry.register(new TestProvider('TestService'));
    registry.seal();

    expect(registry.getDefinitions()).toHaveLength(1);
  });

  it('returns an immutable definition list', () => {
    registry.register(new TestProvider('TestService'));

    expect(Object.isFrozen(registry.getDefinitions())).toBe(true);
  });

  it('returns an empty list before registration', () => {
    expect(registry.getDefinitions()).toEqual([]);
  });

  it('returns an independent snapshot', () => {
    registry.register(new TestProvider('ServiceA'));

    const snapshot = registry.getDefinitions();

    registry.register(new TestProvider('ServiceB'));

    expect(snapshot).toHaveLength(1);
    expect(registry.getDefinitions()).toHaveLength(2);
  });
});

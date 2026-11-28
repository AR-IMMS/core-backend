import { Reflector } from '@nestjs/core';

import { RestateRegistry } from '../../../application/restate-registry';
import { RestateHost } from '../restate-host';
import { restateConfigSchema } from '../restate.config';

describe('RestateHost', () => {
  let registry: RestateRegistry;

  const baseConfig = {
    ingressUrl: 'http://restate:8080',
  };

  beforeEach(() => {
    registry = new RestateRegistry(new Reflector());
  });

  it('does not start when disabled', async () => {
    const host = new RestateHost(
      restateConfigSchema.parse(baseConfig),
      registry,
    );

    await host.start();

    expect(host.isListening()).toBe(false);
  });

  it('rejects startup without registered definitions', async () => {
    const host = new RestateHost(
      restateConfigSchema.parse({
        ...baseConfig,
        hostEnabled: true,
        allowUnsignedRequests: true,
      }),
      registry,
    );

    await expect(host.start()).rejects.toThrow(
      'No Restate definitions registered',
    );

    expect(host.isListening()).toBe(false);
  });

  it('allows shutdown before startup', async () => {
    const host = new RestateHost(
      restateConfigSchema.parse(baseConfig),
      registry,
    );

    await expect(host.shutdown()).resolves.toBeUndefined();
  });
});

import type { ConfigService } from '@nestjs/config';
import { NatsHealthProbe } from '../nats-health.probe';
import { NatsJetStreamService } from '../nats-jetstream.service';

describe('NatsJetStreamService', () => {
  test('stays disabled when NATS_URL is unset and resolves ping cleanly', async () => {
    const config = {
      get: jest.fn().mockReturnValue(undefined),
    } as unknown as ConfigService;
    const service = new NatsJetStreamService(config);

    expect(service.isEnabled()).toBe(false);
    await expect(service.onModuleInit()).resolves.toBeUndefined();
    await expect(
      service.ping(new AbortController().signal),
    ).resolves.toBeUndefined();
    await expect(service.onModuleDestroy()).resolves.toBeUndefined();
  });

  test('reports configured state and delegates NatsHealthProbe checks to ping', async () => {
    const config = {
      get: jest.fn().mockReturnValue('nats://127.0.0.1:4222'),
    } as unknown as ConfigService;
    const service = new NatsJetStreamService(config);
    expect(service.isEnabled()).toBe(true);

    const pingSpy = jest.spyOn(service, 'ping').mockResolvedValue(undefined);
    const probe = new NatsHealthProbe(service);
    const controller = new AbortController();

    await expect(probe.check(controller.signal)).resolves.toBeUndefined();
    expect(pingSpy).toHaveBeenCalledWith(controller.signal);
  });
});

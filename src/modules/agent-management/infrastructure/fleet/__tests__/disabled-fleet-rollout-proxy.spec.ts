import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { FleetUnavailableError } from '../../../application/ports/fleet/fleet-errors';
import {
  FLEET_ROLLOUT_PORT,
  type FleetRolloutPort,
} from '../../../application/ports/fleet/fleet-rollout.port';
import { FleetManagerAdapterModule } from '../fleet-manager-adapter.module';

describe('FleetManagerAdapterModule disabled rollout proxy', () => {
  it('rejects deployment target listing, resume, and cancel with FleetUnavailableError when gRPC target is unset', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        FleetManagerAdapterModule,
      ],
    })
      .overrideProvider(ConfigService)
      .useValue({
        get: () => undefined,
        getOrThrow: () => {
          throw new Error('should not be called when gRPC target is unset');
        },
      })
      .compile();

    const rollout = moduleRef.get<FleetRolloutPort>(FLEET_ROLLOUT_PORT);
    const actor = {
      actorId: 'user-1',
      actorRole: 'IT_ADMIN',
      requestId: 'req-1',
    };

    await expect(
      rollout.listDeploymentTargets({ deploymentId: 'dep-1' }, actor),
    ).rejects.toBeInstanceOf(FleetUnavailableError);
    await expect(
      rollout.resumeDeployment(
        { deploymentId: 'dep-1', idempotencyKey: 'idem-1' },
        actor,
      ),
    ).rejects.toBeInstanceOf(FleetUnavailableError);
    await expect(
      rollout.cancelDeployment(
        { deploymentId: 'dep-1', idempotencyKey: 'idem-2' },
        actor,
      ),
    ).rejects.toBeInstanceOf(FleetUnavailableError);

    await moduleRef.close();
  });
});

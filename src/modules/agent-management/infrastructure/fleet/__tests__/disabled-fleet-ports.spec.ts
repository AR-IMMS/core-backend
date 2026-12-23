import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { FleetInvitationPort } from '../../../application/ports/fleet/fleet-invitation.port';
import { FLEET_INVITATION_PORT } from '../../../application/ports/fleet/fleet-invitation.port';
import type { FleetInstallationPort } from '../../../application/ports/fleet/fleet-installation.port';
import { FLEET_INSTALLATION_PORT } from '../../../application/ports/fleet/fleet-installation.port';
import type { FleetRevocationPort } from '../../../application/ports/fleet/fleet-revocation.port';
import { FLEET_REVOCATION_PORT } from '../../../application/ports/fleet/fleet-revocation.port';
import type { FleetInstallationListPort } from '../../../application/queries/fleet-read.port';
import { FLEET_INSTALLATION_LIST_PORT } from '../../../application/queries/fleet-read.port';
import {
  DisabledFleetInstallationPort,
  disabledFleetProxy,
} from '../disabled-fleet-ports';
import { FleetManagerAdapterModule } from '../fleet-manager-adapter.module';

describe('disabled Fleet ports', () => {
  test('keeps legacy retirement checks available when Fleet is not configured', async () => {
    const installations = new DisabledFleetInstallationPort();
    await expect(installations.findById()).resolves.toBeNull();
    await expect(installations.findActiveByNode()).resolves.toBeNull();
  });

  test('disabledFleetProxy rejects configured methods with outcomeUnknown=false', async () => {
    const invitations = disabledFleetProxy<FleetInvitationPort>([
      'create',
      'cancel',
      'list',
    ]);
    const listPort = disabledFleetProxy<FleetInstallationListPort>(['list']);
    const revocations = disabledFleetProxy<FleetRevocationPort>([
      'revokeAgent',
    ]);

    await expect(invitations.create({} as never)).rejects.toMatchObject({
      outcomeUnknown: false,
    });
    await expect(invitations.cancel({} as never)).rejects.toMatchObject({
      outcomeUnknown: false,
    });
    await expect(
      listPort.list({} as never, { actorId: 'a', requestId: 'r' }),
    ).rejects.toMatchObject({ outcomeUnknown: false });
    await expect(revocations.revokeAgent({} as never)).rejects.toMatchObject({
      outcomeUnknown: false,
    });
  });

  test('FleetManagerAdapterModule provides disabled ports when FLEET_MANAGER_GRPC_TARGET is unset', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          ignoreEnvVars: true,
        }),
        FleetManagerAdapterModule,
      ],
    })
      .overrideProvider(ConfigService)
      .useValue({ get: () => undefined, getOrThrow: () => undefined })
      .compile();

    const invitationPort = moduleRef.get<FleetInvitationPort>(
      FLEET_INVITATION_PORT,
    );
    const installationPort = moduleRef.get<FleetInstallationPort>(
      FLEET_INSTALLATION_PORT,
    );
    const listPort = moduleRef.get<FleetInstallationListPort>(
      FLEET_INSTALLATION_LIST_PORT,
    );
    const revocationPort = moduleRef.get<FleetRevocationPort>(
      FLEET_REVOCATION_PORT,
    );

    await expect(
      installationPort.findActiveByNode({
        nodeId: 'node-1',
        actor: { actorId: 'a', requestId: 'r' },
      }),
    ).resolves.toBeNull();
    await expect(invitationPort.create({} as never)).rejects.toMatchObject({
      outcomeUnknown: false,
    });
    await expect(invitationPort.cancel({} as never)).rejects.toMatchObject({
      outcomeUnknown: false,
    });
    await expect(
      invitationPort.list({} as never, { actorId: 'a', requestId: 'r' }),
    ).rejects.toMatchObject({ outcomeUnknown: false });
    await expect(
      listPort.list({} as never, { actorId: 'a', requestId: 'r' }),
    ).rejects.toMatchObject({ outcomeUnknown: false });
    await expect(revocationPort.revokeAgent({} as never)).rejects.toMatchObject(
      { outcomeUnknown: false },
    );

    await moduleRef.close();
  });
});

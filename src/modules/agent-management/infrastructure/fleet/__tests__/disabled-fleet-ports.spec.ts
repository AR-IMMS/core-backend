import {
  DisabledFleetInstallationPort,
  DisabledFleetInvitationPort,
  DisabledFleetRevocationPort,
} from '../disabled-fleet-ports';

describe('disabled Fleet ports', () => {
  test('keeps legacy retirement checks available when Fleet is not configured', async () => {
    const installations = new DisabledFleetInstallationPort();
    await expect(installations.findActiveByNode()).resolves.toBeNull();
  });

  test('does not accept Fleet invitation or revocation commands when the integration is disabled', async () => {
    await expect(
      new DisabledFleetInvitationPort().create(),
    ).rejects.toMatchObject({ outcomeUnknown: false });
    await expect(
      new DisabledFleetInvitationPort().cancel(),
    ).rejects.toMatchObject({ outcomeUnknown: false });
    await expect(
      new DisabledFleetRevocationPort().revokeAgent(),
    ).rejects.toMatchObject({ outcomeUnknown: false });
  });
});

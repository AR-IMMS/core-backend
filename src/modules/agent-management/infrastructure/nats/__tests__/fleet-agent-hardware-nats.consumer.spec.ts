import {
  classifyHardwareMessageAction,
  parseAgentHardwareUpdatedMessage,
} from '../fleet-agent-hardware-nats.consumer';

describe('FleetAgentHardwareNatsConsumer', () => {
  it('parses valid fleet.agent.hardware_updated messages and updates Asset hardware', async () => {
    const updateHardwareByAgentId = jest.fn().mockResolvedValue(true);
    const payload = JSON.stringify({
      event_id: 'hardware:53f483f1-41e8-478f-97b5-2a408dddeaa7:abcd1234',
      event_type: 'fleet.agent.hardware_updated',
      schema_version: 1,
      occurred_at: '2026-12-19T09:12:34Z',
      data: {
        agent_id: '53f483f1-41e8-478f-97b5-2a408dddeaa7',
        serial_number: 'PF3A9K21',
        cpu_arch: 'amd64',
        primary_ip: '192.168.1.45',
        ip_addresses: ['192.168.1.45'],
        os: 'windows',
        os_version: 'Windows 11 Pro 23H2',
        vendor: 'LENOVO',
        hostname: 'DESKTOP-WIN11',
        observed_at: '2026-12-19T09:12:34Z',
      },
    });

    expect(parseAgentHardwareUpdatedMessage(payload)).not.toBeNull();
    await expect(
      classifyHardwareMessageAction(payload, { updateHardwareByAgentId }),
    ).resolves.toBe('ack');

    expect(updateHardwareByAgentId).toHaveBeenCalledWith({
      agentId: '53f483f1-41e8-478f-97b5-2a408dddeaa7',
      hardware: {
        serialNumber: 'PF3A9K21',
        cpuArch: 'amd64',
        primaryIp: '192.168.1.45',
        ipAddresses: ['192.168.1.45'],
        os: 'windows',
        osVersion: 'Windows 11 Pro 23H2',
        vendor: 'LENOVO',
        hostname: 'DESKTOP-WIN11',
        observedAt: '2026-12-19T09:12:34Z',
      },
    });
  });

  it('terms malformed payloads and naks transient persistence errors', async () => {
    const updateHardwareByAgentId = jest
      .fn()
      .mockRejectedValue(new Error('mongo unavailable'));

    await expect(
      classifyHardwareMessageAction('{bad', { updateHardwareByAgentId }),
    ).resolves.toBe('term');

    const valid = JSON.stringify({
      event_id: 'hardware:53f483f1-41e8-478f-97b5-2a408dddeaa7:abcd1234',
      event_type: 'fleet.agent.hardware_updated',
      schema_version: 1,
      occurred_at: '2026-12-19T09:12:34Z',
      data: {
        agent_id: '53f483f1-41e8-478f-97b5-2a408dddeaa7',
        observed_at: '2026-12-19T09:12:34Z',
      },
    });
    await expect(
      classifyHardwareMessageAction(valid, { updateHardwareByAgentId }),
    ).resolves.toBe('nak');
  });
});

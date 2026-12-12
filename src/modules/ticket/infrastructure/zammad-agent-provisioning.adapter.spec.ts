import { ZammadAgentProvisioningError } from '../application/zammad-agent-provisioning.port';
import { ZammadAgentProvisioningAdapter } from './zammad-agent-provisioning.adapter';

describe('ZammadAgentProvisioningAdapter', () => {
  const config = {
    baseUrl: 'http://zammad-nginx:8080',
    privateHttpOrigin: 'http://zammad-nginx:8080',
    apiToken: 'fixture-token',
    expectedGroupId: 2,
    timeoutMs: 5_000,
  };
  const policy = {
    serviceUserId: 3,
    excludedHumanUserIds: [1, 3, 4],
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function jsonResponse(status: number, body: unknown) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }

  function parseRequestBody(init?: RequestInit): unknown {
    if (typeof init?.body !== 'string') {
      throw new Error('Expected JSON string request body');
    }
    return JSON.parse(init.body);
  }

  it('creates a Zammad Agent with full approved group access when not found by email', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse(200, []))
      .mockResolvedValueOnce(
        jsonResponse(201, {
          id: 12,
          email: 'op@example.test',
          active: true,
          role_ids: [2],
          group_ids: { '2': ['full'] },
        }),
      );

    const adapter = new ZammadAgentProvisioningAdapter(config, policy);
    const res = await adapter.ensureEligibleAgent({
      email: 'OP@EXAMPLE.TEST',
      username: 'operator1',
      displayName: 'Alice Operator',
    });

    expect(res).toEqual({ zammadUserId: 12, created: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'http://zammad-nginx:8080/api/v1/users/search?query=op%40example.test',
    );
    const postInit = fetchMock.mock.calls[1]?.[1];
    expect(postInit?.method).toBe('POST');
    expect(parseRequestBody(postInit)).toEqual({
      firstname: 'Alice',
      lastname: 'Operator',
      email: 'op@example.test',
      active: true,
      roles: ['Agent'],
      group_ids: { '2': ['full'] },
    });
  });

  it('idempotently activates and grants full group access when existing user lacks group permissions', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse(200, [
          {
            id: 15,
            email: 'tech@example.test',
            active: false,
            role_ids: [3],
            group_ids: { '7': ['read'] },
          },
        ]),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, [
          { id: 1, name: 'Admin' },
          { id: 2, name: 'Agent' },
        ]),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          id: 15,
          email: 'tech@example.test',
          active: true,
          role_ids: [3, 2],
          group_ids: { '7': ['read'], '2': ['full'] },
        }),
      );

    const adapter = new ZammadAgentProvisioningAdapter(config, policy);
    const res = await adapter.ensureEligibleAgent({
      email: 'tech@example.test',
      username: 'tech1',
      displayName: null,
    });

    expect(res).toEqual({ zammadUserId: 15, created: false });
    const putInit = fetchMock.mock.calls[2]?.[1];
    expect(putInit?.method).toBe('PUT');
    expect(parseRequestBody(putInit)).toEqual({
      active: true,
      role_ids: [3, 2],
      group_ids: { '7': ['read'], '2': ['full'] },
    });
  });

  it('rejects excluded system users matching search', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse(200, [
        {
          id: 3,
          email: 'arimms-service@system.local',
          active: true,
          role_ids: [1, 2],
          group_ids: { '2': ['full'] },
        },
      ]),
    );

    const adapter = new ZammadAgentProvisioningAdapter(config, policy);
    await expect(
      adapter.ensureEligibleAgent({
        email: 'arimms-service@system.local',
        username: 'svc',
        displayName: null,
      }),
    ).rejects.toMatchObject({
      code: 'EXCLUDED_USER',
    } satisfies Partial<ZammadAgentProvisioningError>);
  });

  it('revokes only approved group access from existing Zammad user', async () => {
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse(200, {
          id: 15,
          email: 'tech@example.test',
          active: true,
          role_ids: [2],
          group_ids: { '2': ['full'], '9': ['read'] },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          id: 15,
          email: 'tech@example.test',
          active: true,
          role_ids: [2],
          group_ids: { '9': ['read'] },
        }),
      );

    const adapter = new ZammadAgentProvisioningAdapter(config, policy);
    await adapter.revokeGroupAccess(15);

    const putInit = fetchMock.mock.calls[1]?.[1];
    expect(putInit?.method).toBe('PUT');
    expect(parseRequestBody(putInit)).toEqual({
      group_ids: { '9': ['read'] },
    });
  });
});

import type { ConfigService } from '@nestjs/config';
import { SreAgentDispatchTerminalError } from '../../../application/investigation-dispatch.port';
import { HttpSreAgentDispatchAdapter } from '../http-sre-agent-dispatch.adapter';

const sampleCtx = {
  investigation_id: 'inv-1',
  incident_id: 'inc-1',
  title: 'Test',
  severity: 'HIGH',
  status: 'INVESTIGATING',
  root_asset_ref: 'workload:edge-worker',
  asset_refs: ['workload:edge-worker'],
  blast_radius_asset_refs: ['workload:edge-worker'],
  graph_version: 'agv1',
  assets: [],
  edges: [],
  alerts: [],
  window: { start: '2026-12-12T09:45:00Z', end: '2026-12-12T10:00:00Z' },
};

function makeConfig(): ConfigService {
  return {
    get: (key: string) => {
      if (key === 'SRE_AGENT_BASE_URL') return 'http://sre-agent:8090';
      if (key === 'SRE_AGENT_DISPATCH_TOKEN') return 'token-dispatch-123456';
      return undefined;
    },
  } as unknown as ConfigService;
}

describe('HttpSreAgentDispatchAdapter', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('succeeds on 202 and sends Bearer token', async () => {
    const fetchMock = jest.fn<
      Promise<Response>,
      [string | URL | Request, RequestInit?]
    >(() => Promise.resolve(new Response('{}', { status: 202 })));
    global.fetch = fetchMock;

    const adapter = new HttpSreAgentDispatchAdapter(makeConfig());
    await expect(adapter.dispatch(sampleCtx)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://sre-agent:8090/v1/investigations');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer token-dispatch-123456',
    });
  });

  it('throws SreAgentDispatchTerminalError on 4xx and retryable Error on 5xx', async () => {
    const fetchMock = jest
      .fn<Promise<Response>, [string | URL | Request, RequestInit?]>()
      .mockResolvedValueOnce(new Response('bad request', { status: 400 }))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    global.fetch = fetchMock;

    const adapter = new HttpSreAgentDispatchAdapter(makeConfig());
    await expect(adapter.dispatch(sampleCtx)).rejects.toThrow(
      SreAgentDispatchTerminalError,
    );
    await expect(adapter.dispatch(sampleCtx)).rejects.toThrow(
      /dispatch failed \(503\)/,
    );
  });
});

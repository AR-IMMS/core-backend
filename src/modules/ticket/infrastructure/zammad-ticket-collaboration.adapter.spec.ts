import { randomUUID } from 'node:crypto';
import { ZammadTicketCollaborationAdapter } from './zammad-ticket-collaboration.adapter';

describe('Zammad Ticket collaboration adapter', () => {
  const apiToken = randomUUID();
  const adapter = new ZammadTicketCollaborationAdapter({
    baseUrl: 'http://127.0.0.1:3040',
    apiToken,
    expectedGroupId: 2,
    timeoutMs: 5000,
  });
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  afterEach(() => jest.restoreAllMocks());

  it('creates a mention for the mapped user through From', async () => {
    const http = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(json(true, 201));
    await expect(adapter.mention(10, 5, 'fixture')).resolves.toBeUndefined();
    const [url, init] = http.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:3040/api/v1/mentions');
    expect(new Headers(init?.headers).get('From')).toBe('5');
    const body = init?.body;
    if (typeof body !== 'string') throw new Error('Expected a JSON body');
    expect(JSON.parse(body) as unknown).toEqual({
      mentionable_type: 'Ticket',
      mentionable_id: 10,
    });
  });

  it('falls back after an impersonation denial without forwarding the header or error', async () => {
    const http = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        json({ error: 'upstream error echo ' + apiToken }, 403),
      )
      .mockResolvedValueOnce(json({ id: 17, ticket_id: 10 }, 201));
    await expect(adapter.mention(10, 5, 'fixture')).resolves.toBe(17);
    const [url, init] = http.mock.calls[1];
    expect(url).toBe('http://127.0.0.1:3040/api/v1/ticket_articles');
    expect(new Headers(init?.headers).has('From')).toBe(false);
    const body = init?.body;
    if (typeof body !== 'string') throw new Error('Expected a JSON body');
    expect(JSON.parse(body) as unknown).toMatchObject({
      ticket_id: 10,
      content_type: 'text/html',
      internal: true,
      body: '<a data-mention-user-id="5">Mentioned teammate</a>',
    });
    http.mockResolvedValueOnce(json({ error: apiToken }, 502));
    await expect(adapter.mention(10, 5, 'fixture')).rejects.toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE',
      message: 'Ticket read failed: UPSTREAM_UNAVAILABLE',
    });
    expect(http).toHaveBeenCalledTimes(3);
  });

  it('projects only Ticket links and rejects unrelated mention readback', async () => {
    const http = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        json({
          links: [
            {
              link_object: 'Ticket',
              link_object_value: 12,
              link_type: 'parent',
            },
            {
              link_object: 'KnowledgeBase::Answer::Translation',
              link_object_value: 99,
              link_type: 'normal',
            },
          ],
          assets: { private: apiToken },
        }),
      )
      .mockResolvedValueOnce(
        json({
          mentions: [
            {
              id: 1,
              user_id: 4,
              mentionable_type: 'Ticket',
              mentionable_id: 12,
              created_at: '2026-12-01T01:02:03Z',
            },
          ],
        }),
      );
    await expect(adapter.related(10)).resolves.toEqual([
      { targetId: 12, type: 'parent' },
    ]);
    await expect(adapter.mentions(10)).rejects.toMatchObject({
      code: 'INVALID_UPSTREAM_RESPONSE',
    });
    expect(http.mock.calls.map(([url]) => url)).toEqual([
      'http://127.0.0.1:3040/api/v1/links?link_object=Ticket&link_object_value=10',
      'http://127.0.0.1:3040/api/v1/mentions?mentionable_type=Ticket&mentionable_id=10',
    ]);
  });
});

import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { ZammadTicketWorkflowAdapter } from './zammad-ticket-workflow.adapter';

async function server(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  timeoutMs = 1000,
) {
  const service = createServer(handler);
  await new Promise<void>((resolve) => service.listen(0, '127.0.0.1', resolve));
  const adapter = new ZammadTicketWorkflowAdapter(
    {
      baseUrl: `http://127.0.0.1:${(service.address() as AddressInfo).port}`,
      apiToken: 'fake-secret',
      expectedGroupId: 2,
      timeoutMs,
    },
    7,
  );
  return {
    adapter,
    close: () => {
      service.closeAllConnections();
      service.close();
    },
  };
}

describe('Zammad workflow HTTP contract', () => {
  it('projects only active priority metadata and resolves display color from upstream data rather than IDs', async () => {
    const fixture = await server((req, res) => {
      expect(req.url).toBe('/api/v1/ticket_priorities');
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify([
          { id: 41, name: '1 low', active: true, ui_color: 'low-priority' },
          { id: 4, name: '2 normal', active: true, ui_color: null },
          { id: 17, name: '3 high', active: true, ui_color: 'high-priority' },
          { id: 99, name: '4 critical', active: false, ui_color: null },
        ]),
      );
    });
    try {
      await expect(fixture.adapter.priorities()).resolves.toEqual([
        { id: 41, label: 'Low', color: 'green' },
        { id: 4, label: 'Normal', color: 'cyan' },
        { id: 17, label: 'High', color: 'amber' },
      ]);
    } finally {
      fixture.close();
    }
  });

  it.each([401, 403, 503])(
    'fails closed without retry after upstream status %d',
    async (status) => {
      let calls = 0;
      const fixture = await server((_req, res) => {
        calls++;
        res.writeHead(status).end();
      });
      try {
        await expect(
          fixture.adapter.update(31, { state_id: 2 }),
        ).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE' });
        expect(calls).toBe(1);
      } finally {
        fixture.close();
      }
    },
  );

  it.each(['timeout', 'connection loss'])(
    'does not retry Article append after %s',
    async (failure) => {
      let calls = 0;
      const fixture = await server((req) => {
        calls++;
        if (failure === 'connection loss') req.socket.destroy();
      }, 400);
      try {
        await expect(
          fixture.adapter.append(31, 'Internal note', 'receipt'),
        ).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE' });
        expect(calls).toBe(1);
      } finally {
        fixture.close();
      }
    },
  );

  it('rejects an Article response that identifies another Ticket', async () => {
    const fixture = await server((_req, res) => {
      res
        .writeHead(201, { 'Content-Type': 'application/json' })
        .end('{"id":42,"ticket_id":32}');
    });
    try {
      await expect(
        fixture.adapter.append(31, 'Internal note', 'receipt'),
      ).rejects.toMatchObject({ code: 'INVALID_UPSTREAM_RESPONSE' });
    } finally {
      fixture.close();
    }
  });
  it('sends a scoped create with independent responsibility and a silent note marker', async () => {
    let captured: unknown;
    let auth: string | undefined;
    let route: string | undefined;
    const fixture = await server((req, res) => {
      auth = req.headers.authorization;
      route = req.url;
      req.setEncoding('utf8').once('data', (chunk: string) => {
        captured = JSON.parse(chunk) as unknown;
      });
      req.once('end', () =>
        res
          .writeHead(201, { 'Content-Type': 'application/json' })
          .end('{"id":42}'),
      );
    });
    try {
      await expect(
        fixture.adapter.create({
          title: 'Test',
          ownerId: 4,
          assigneeId: 5,
          priorityId: 2,
          stateId: 1,
          body: 'Plain',
          marker: 'receipt',
        }),
      ).resolves.toBe(42);
      expect(route).toBe('/api/v1/tickets');
      expect(auth).toBe('Token token=fake-secret');
      expect(captured).toEqual({
        title: 'Test',
        group_id: 2,
        customer_id: 7,
        owner_id: 5,
        arimms_business_owner: 4,
        state_id: 1,
        priority_id: 2,
        article: {
          subject: 'AR-IMMS operation receipt',
          body: 'Plain',
          type: 'note',
          sender: 'Agent',
          content_type: 'text/plain',
          internal: true,
        },
      });
    } finally {
      fixture.close();
    }
  });

  it('lists a canonical Ticket even when free-text search has no indexed matches', async () => {
    const fixture = await server((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (req.method !== 'POST' || req.url !== '/api/v1/tickets/search') {
          res.end('[]');
          return;
        }
        const body = JSON.parse(Buffer.concat(chunks).toString()) as unknown;
        expect(body).toEqual({
          condition: {
            operator: 'AND',
            conditions: [
              { name: 'ticket.group_id', operator: 'is', value: [2] },
              { name: 'ticket.id', operator: 'is greater than', value: 0 },
            ],
          },
          sort_by: 'id',
          order_by: 'asc',
          limit: 21,
        });
        res.end('[{"id":5}]');
      });
    });
    try {
      await expect(
        fixture.adapter.search({ after: 0, limit: 21 }),
      ).resolves.toEqual([5]);
    } finally {
      fixture.close();
    }
  });

  it('sets structured search filters and rejects non-monotonic results', async () => {
    let captured: unknown;
    const fixture = await server((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        captured = JSON.parse(
          Buffer.concat(chunks).toString() || 'null',
        ) as unknown;
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end('[{"id":7},{"id":6}]');
      });
    });
    try {
      await expect(
        fixture.adapter.search({
          after: 4,
          limit: 4,
          visibleTo: 5,
          ownerId: 4,
          assigneeId: 5,
          priorityId: 3,
          stateId: 1,
          search: 'Kiểm tra quạt rack',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_UPSTREAM_RESPONSE' });
      expect(captured).toEqual({
        condition: {
          operator: 'AND',
          conditions: [
            { name: 'ticket.group_id', operator: 'is', value: [2] },
            { name: 'ticket.id', operator: 'is greater than', value: 4 },
            {
              name: 'ticket.arimms_business_owner',
              operator: 'is',
              value: [4],
            },
            { name: 'ticket.owner_id', operator: 'is', value: [5] },
            { name: 'ticket.state_id', operator: 'is', value: [1] },
            { name: 'ticket.priority_id', operator: 'is', value: [3] },
            {
              operator: 'OR',
              conditions: [
                { name: 'ticket.owner_id', operator: 'is', value: [5] },
                {
                  name: 'ticket.arimms_business_owner',
                  operator: 'is',
                  value: [5],
                },
              ],
            },
            {
              name: 'ticket.title',
              operator: 'contains',
              value: 'Kiểm tra quạt rack',
            },
          ],
        },
        sort_by: 'id',
        order_by: 'asc',
        limit: 4,
      });
    } finally {
      fixture.close();
    }
  });

  it('matches ticket numbers and hostnames as structured filters and sends an explicit null deadline on close', async () => {
    const inputs: unknown[] = [];
    const fixture = await server((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        inputs.push(JSON.parse(Buffer.concat(chunks).toString()) as unknown);
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(req.method === 'PUT' ? '{"id":7}' : '[{"id":7}]');
      });
    });
    try {
      for (const search of ['#42003', 'srv-api-prod-01']) {
        await expect(
          fixture.adapter.search({ after: 0, limit: 4, search }),
        ).resolves.toEqual([7]);
      }
      await expect(
        fixture.adapter.search({
          after: 0,
          limit: 4,
          search: 'title:(private*)',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_UPSTREAM_RESPONSE' });
      await fixture.adapter.update(7, { state_id: 4, pending_time: null });
      expect(inputs).toHaveLength(3);
      const [numberSearch, hostnameSearch] = inputs as {
        condition: { conditions: unknown[] };
      }[];
      expect(numberSearch.condition.conditions).toContainEqual({
        operator: 'OR',
        conditions: [
          { name: 'ticket.title', operator: 'contains', value: '#42003' },
          { name: 'ticket.number', operator: 'contains', value: '42003' },
        ],
      });
      expect(hostnameSearch.condition.conditions).toContainEqual({
        name: 'ticket.title',
        operator: 'contains',
        value: 'srv-api-prod-01',
      });
      expect(inputs[2]).toEqual({ state_id: 4, pending_time: null });
    } finally {
      fixture.close();
    }
  });

  it('does not retry or follow a redirect after a mutation', async () => {
    let calls = 0;
    const fixture = await server((_req, res) => {
      calls++;
      res.writeHead(302, { Location: '/somewhere' }).end();
    });
    try {
      await expect(
        fixture.adapter.update(31, { owner_id: 5 }),
      ).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE' });
      expect(calls).toBe(1);
    } finally {
      fixture.close();
    }
  });
});

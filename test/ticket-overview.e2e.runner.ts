import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { createConnection, STATES } from 'mongoose';
import request from 'supertest';
import type { HumanAccessPort, HumanDirectoryEntry } from '@modules/iam';
import { getRolePermissions } from '@modules/iam/domain/role-permissions';
import { PermissionCatalogService } from '@modules/iam/application/permission-catalog.service';
import { HumanPermissionGuard } from '@modules/iam/presentation/human-permission.guard';
import { CoreZodValidationPipe } from '@platform/http/validation/zod-validation.pipe';
import { MongoUnitOfWork } from '@platform/events/infrastructure/mongodb/mongo-unit-of-work';
import { GetAuthorizedTicket } from '../src/modules/ticket/application/get-authorized-ticket';
import { TicketEvidence } from '../src/modules/ticket/application/ticket-evidence';
import { TicketJournal } from '../src/modules/ticket/application/ticket-journal';
import { TicketWorkflow } from '../src/modules/ticket/application/ticket-workflow';
import { MongoTicketJournalStore } from '../src/modules/ticket/infrastructure/mongodb/mongo-ticket-journal.store';
import { ZammadTicketWorkflowAdapter } from '../src/modules/ticket/infrastructure/zammad-ticket-workflow.adapter';
import { ZammadTicketReadAdapter } from '../src/modules/ticket/infrastructure/zammad-ticket-read.adapter';
import { TicketController } from '../src/modules/ticket/presentation/ticket.controller';
import { TicketExtrasController } from '../src/modules/ticket/presentation/ticket-extras.controller';
import { TicketWorkflowController } from '../src/modules/ticket/presentation/ticket-workflow.controller';
import { resolveMongoTestConfig } from './mongodb-test-config';

const owner = randomUUID();
const technician = randomUUID();
const outsider = randomUUID();
const now = new Date().toISOString();
const pending = new Date(Date.now() + 60 * 60 * 1000).toISOString();
const principal = (
  id: string,
  role: HumanDirectoryEntry['role'],
): HumanDirectoryEntry => ({
  userId: id,
  username: role.toLowerCase(),
  email: 'user@example.test',
  displayName: role,
  status: 'ACTIVE',
  role,
});
const profiles = new Map<string, HumanDirectoryEntry>([
  [owner, principal(owner, 'OPERATOR')],
  [technician, principal(technician, 'TECHNICIAN')],
  [outsider, principal(outsider, 'TECHNICIAN')],
]);
const authHeader = (id: string) => 'Bearer ' + id;
const initial = {
  id: 1,
  ticket_id: 7,
  created_at: now,
  created_by_id: 6,
  type: 'note',
  content_type: 'text/plain',
  body: 'Initial description',
  subject: null as string | null,
  internal: true,
};
const records = [
  {
    id: 7,
    number: '42003',
    title: 'Inspect srv-api-prod-01',
    group_id: 2,
    owner_id: 5,
    arimms_business_owner: 4,
    customer_id: 7,
    state_id: 3,
    priority_id: 2,
    created_at: now,
    updated_at: now,
    pending_time: pending as string | null,
    created_by_id: 4,
  },
];
records.push({
  ...records[0],
  id: 8,
  number: '42004',
  title: 'Other visible Ticket',
  owner_id: 4,
  state_id: 2,
  pending_time: null,
});
const notes = [initial];
const token = randomUUID();

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk as Uint8Array));
  return JSON.parse(Buffer.concat(chunks).toString()) as unknown;
}
async function fakeZammad(req: IncomingMessage): Promise<[number, unknown]> {
  const route = req.url;
  if (req.headers.authorization !== 'Token token=' + token)
    return [401, { error: 'unauthorized' }];
  if (route === '/api/v1/ticket_states') {
    return [
      200,
      ['new', 'open', 'pending reminder', 'closed'].map((name, i) => ({
        name,
        id: i + 1,
        active: true,
        next_state_id: null,
      })),
    ];
  }
  if (route === '/api/v1/tickets/search') {
    const search = (await readBody(req)) as {
      condition: { conditions: { name?: string; value?: number }[] };
    };
    const after =
      search.condition.conditions.find(({ name }) => name === 'ticket.id')
        ?.value ?? 0;
    return [
      200,
      records.filter(({ id }) => id > after).map(({ id }) => ({ id })),
    ];
  }
  if (route === '/api/v1/ticket_articles/by_ticket/7') return [200, notes];
  if (route === '/api/v1/ticket_articles' && req.method === 'POST') {
    const data = (await readBody(req)) as { body: string; subject: string };
    const note = { ...initial, ...data, id: notes.length + 1 };
    notes.push(note);
    return [201, note];
  }
  const ticket = records.find(({ id }) => route === '/api/v1/tickets/' + id);
  if (!ticket) return [404, {}];
  if (req.method === 'PUT') Object.assign(ticket, await readBody(req));
  return [200, ticket];
}

void describe('Ticket overview and activity through HTTP, Zammad transport and MongoDB', () => {
  let app: INestApplication;
  let zammad: Server;
  let connection: ReturnType<typeof createConnection>;
  const scope = {
    instanceKey: 'ticket-overview-' + randomUUID(),
    approvedGroupId: 2,
  };
  const mapping = (coreUserId: string, zammadUserId: number) => ({
    ...scope,
    coreUserId,
    zammadUserId,
    status: 'ACTIVE' as const,
    revision: 1,
    approvedByCoreUserId: owner,
    approvalReference: 'ticket-overview-fixture',
    validatedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const mappings = [
    mapping(owner, 4),
    mapping(technician, 5),
    mapping(outsider, 9),
  ];
  before(
    async () => {
      const config = resolveMongoTestConfig();
      connection = await createConnection(config.uri, {
        serverSelectionTimeoutMS: 5_000,
      }).asPromise();
      const store = new MongoTicketJournalStore(connection);
      await store.initialize();
      zammad = createServer((req, res) => {
        void fakeZammad(req)
          .then(([status, body]) =>
            res
              .writeHead(status, { 'Content-Type': 'application/json' })
              .end(JSON.stringify(body)),
          )
          .catch(() => res.writeHead(500).end());
      });
      await new Promise<void>((resolve) =>
        zammad.listen(0, '127.0.0.1', resolve),
      );
      const upstreamConfig = {
        baseUrl: 'http://127.0.0.1:' + (zammad.address() as AddressInfo).port,
        apiToken: token,
        expectedGroupId: 2,
        timeoutMs: 5000,
      };
      const reader = new ZammadTicketReadAdapter(upstreamConfig);
      const upstream = new ZammadTicketWorkflowAdapter(upstreamConfig, 7);
      const iam: HumanAccessPort = {
        getPrincipal: (id) => Promise.resolve(profiles.get(id) ?? null),
        hasAllPermissions: (id, permissions) => {
          const profile = profiles.get(id);
          return Promise.resolve(
            !!profile &&
              permissions.every((permission) =>
                getRolePermissions(profile.role).includes(permission),
              ),
          );
        },
      };
      const auth = new GetAuthorizedTicket(
        iam,
        {
          findActiveMapping: (id) =>
            Promise.resolve(mappings.find((m) => m.coreUserId === id) ?? null),
          findActiveMappingByExternalId: (id) =>
            Promise.resolve(
              mappings.find((m) => m.zammadUserId === id) ?? null,
            ),
          findActiveMappingsByExternalIds: (ids) =>
            Promise.resolve(
              mappings.filter((m) => ids.includes(m.zammadUserId)),
            ),
        },
        {
          getEligibleHuman: (id) =>
            Promise.resolve(
              mappings.some((m) => m.zammadUserId === id)
                ? { externalUserId: id, groupId: 2 }
                : null,
            ),
        },
        reader,
        scope,
        store,
      );
      const workflow = new TicketWorkflow(
        auth,
        iam,
        upstream,
        reader,
        new TicketJournal(store, new MongoUnitOfWork(connection), {
          append: () => Promise.resolve(),
        }),
        store,
        { getAsset: () => Promise.resolve(null) },
        scope,
        6,
        undefined,
        {
          identities: {
            getIdentity: (id) => Promise.resolve(profiles.get(id) ?? null),
            listActiveByRoles: () => Promise.resolve([]),
            getIdentities: (ids) =>
              Promise.resolve(ids.flatMap((id) => profiles.get(id) ?? [])),
          },
          candidates: { listCandidates: () => Promise.resolve([]) },
        },
      );
      const module = await Test.createTestingModule({
        controllers: [
          TicketExtrasController,
          TicketController,
          TicketWorkflowController,
        ],
        providers: [
          { provide: TicketWorkflow, useValue: workflow },
          { provide: TicketEvidence, useValue: {} },
        ],
      }).compile();
      app = module.createNestApplication();
      app.setGlobalPrefix('api/v1');
      app.useGlobalPipes(new CoreZodValidationPipe());
      app.useGlobalGuards(
        new HumanPermissionGuard(
          new Reflector(),
          new PermissionCatalogService(),
        ),
      );
      app.use((req: Request, _res: Response, next: NextFunction) => {
        const id = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
        const profile = profiles.get(id);
        if (profile)
          Object.assign(req, {
            user: {
              ...profile,
              effectivePermissions: getRolePermissions(profile.role),
            },
          });
        next();
      });
      await app.init();
    },
    { timeout: 30_000 },
  );

  after(async () => {
    await app?.close();
    if (zammad) {
      zammad.closeAllConnections();
      await new Promise<void>((resolve) => zammad.close(() => resolve()));
    }
    if (connection?.readyState === STATES.connected) {
      const db = connection.getClient().db(connection.name);
      for (const name of [
        'ticket_operation_receipts',
        'ticket_business_contexts',
        'ticket_archives',
      ]) {
        await db.collection(name).deleteMany({ instance: scope.instanceKey });
      }
      await connection.close();
    }
  });

  void it(
    'handles overview, attributable notes, Pending closure, timeline and archive across persisted reads',
    { timeout: 30_000 },
    async () => {
      const api = request(app.getHttpServer() as Server);
      const root = '/api/v1/tickets';
      const path = root + '/7';
      await api
        .get(path)
        .set('Authorization', authHeader(outsider))
        .expect(404);
      const list = await api
        .get(root)
        .query({ search: '#42003' })
        .set('Authorization', authHeader(owner))
        .expect(200);
      assert.partialDeepStrictEqual(list.body, {
        items: [
          {
            ticket_id: 7,
            pending_until: pending,
            state: 'PENDING',
            opened_by: { user_id: owner },
          },
        ],
      });
      await api
        .get(path)
        .set('Authorization', authHeader(technician))
        .expect(200)
        .expect(({ body }) => {
          assert.partialDeepStrictEqual(body, {
            description: 'Initial description',
            assignee: { user_id: technician },
          });
        });
      await api
        .get(root + '/summary')
        .set('Authorization', authHeader(technician))
        .expect(200)
        .expect(({ body }) => {
          assert.partialDeepStrictEqual(body, {
            all_active: 1,
            pending: 1,
            archived: 0,
            assigned_to_me: 1,
          });
        });
      const articleKey = randomUUID();
      for (let i = 0; i < 2; i++) {
        await api
          .post(path + '/articles')
          .set('Authorization', authHeader(technician))
          .set('Idempotency-Key', articleKey)
          .send({ body: 'Verified current status' })
          .expect(201);
      }
      assert.equal(notes.length, 2);
      await api
        .get(path + '/articles')
        .set('Authorization', authHeader(owner))
        .expect(200)
        .expect(({ body }) => {
          assert.partialDeepStrictEqual(body, {
            items: [
              { article_id: 1, is_initial_description: true, author: null },
              {
                article_id: 2,
                is_initial_description: false,
                author: { user_id: technician },
              },
            ],
          });
        });
      await api
        .post(path + '/close')
        .set('Authorization', authHeader(technician))
        .set('Idempotency-Key', randomUUID())
        .send({ outcome: 'Verified' })
        .expect(403);
      await api
        .post(path + '/close')
        .set('Authorization', authHeader(owner))
        .set('Idempotency-Key', randomUUID())
        .send({ outcome: 'Verified' })
        .expect(200);
      assert.equal(records[0].pending_time, null);
      await api
        .post(path + '/archive')
        .set('Authorization', authHeader(owner))
        .set('Idempotency-Key', randomUUID())
        .send({ reason: 'Completed' })
        .expect(200);
      await api
        .get(path + '/timeline')
        .set('Authorization', authHeader(technician))
        .expect(404);
      const page = await api
        .get(path + '/timeline?page_size=1')
        .set('Authorization', authHeader(owner))
        .expect(200);
      assert.partialDeepStrictEqual(page.body, {
        items: [{ action: 'archived' }],
      });
      const next = (page.body as { pagination: { next_cursor: string } })
        .pagination.next_cursor;
      await api
        .get(path + '/timeline')
        .query({ cursor: next })
        .set('Authorization', authHeader(owner))
        .expect(200)
        .expect(({ body }) => {
          assert.partialDeepStrictEqual(body, {
            items: [
              {
                action: 'closed',
                note: 'Verified',
                actor: { user_id: owner },
                changes: [{ field: 'state', from: 'PENDING', to: 'CLOSED' }],
              },
            ],
          });
        });
      await api
        .get(root + '/archived')
        .set('Authorization', authHeader(owner))
        .expect(200)
        .expect(({ body }) => {
          assert.partialDeepStrictEqual(body, {
            items: [
              {
                ticket_id: 7,
                is_archived: true,
                pending_until: null,
                state: 'CLOSED',
              },
            ],
          });
        });
      await api
        .get(root + '/summary')
        .set('Authorization', authHeader(owner))
        .expect(200)
        .expect(({ body }) => {
          assert.partialDeepStrictEqual(body, {
            all_active: 1,
            open: 1,
            closed: 0,
            archived: 1,
          });
        });
    },
  );
});
